// End-to-end: what the load test does when a step or a call of the clean-up fails, and what it says then.

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { NOTE, OLD, ROOM, TOKEN } from "./clean-up-shared.ts";
import { makeSite } from "./clean-up-site.ts";
import { itemAt, parse } from "./helpers.ts";
import {
  CLEAN_UP,
  PASSWORD,
  SECRETS,
  SHOP,
  loadScript,
  makeShop,
  serve,
  stopSites,
} from "./k6-shared.ts";
import { play } from "./k6-stand-in.ts";
import { call } from "./unique-shared.ts";

afterEach(stopSites);

const UUID = String.raw`[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}`;
/** Plays SHOP with its clean-up on a site that refuses these calls. */
const refusing = async (refuse: Record<string, number>, rounds = 1) => {
  const site = makeShop(refuse);
  const base = await serve(site.reply);
  const played = await play(loadScript(SHOP, { cleanUp: CLEAN_UP }), {
    env: { BASE_URL: base, ...SECRETS },
    rounds,
  });
  return { ...played, site };
};
const failed = (checks: { name: string; passed: boolean }[]): string[] =>
  checks.filter(({ passed }) => !passed).map(({ name }) => name);
const note = (second: number, status = 201) =>
  call(second, "POST", "/notes", {
    body: {},
    status,
    response: { data: { id: NOTE, tag: "tag-12345678" } },
  });

test("a refused step ends its round after the clean-up, counts as failed, and is named by its number and path", async () => {
  const { checks, rates, said, sent, site } = await refusing({
    "POST /assets": 500,
  });

  assert.deepEqual(
    site.calls.map(({ method, path }) => `${method} ${path.split("/")[1]}`),
    // The asset was never made, so its DELETE is not sent.
    ["POST sign-in", "GET csrf", "POST rooms", "POST assets", "DELETE rooms"]
  );
  assert.deepEqual(failed(checks), ["4. POST /assets"]);
  assert.deepEqual(rates, { rounds_passed: [false] });
  assert.equal(said, "Step 4. POST /assets: got 500.");
  assert.equal(itemAt(sent, 3).isExpected, false);
  assert.deepEqual(site.left(), []);
});

test("a failed round does not end the test: the next round starts from the beginning, and there is a pause after each one", async () => {
  const { rates, sleeps, site } = await refusing({ "PATCH /rooms": 503 }, 3);

  assert.deepEqual(rates, { rounds_passed: [false, false, false] });
  assert.equal(site.calls.filter(({ path }) => path === "/sign-in").length, 3);
  assert.deepEqual(sleeps, [1, 1, 1]);
  assert.deepEqual(site.left(), []);
});

test("a failed call of the clean-up is a failed check and is told, and the next one is still sent", async () => {
  const { checks, rates, said, site } = await refusing({
    "DELETE /assets": 500,
  });

  assert.deepEqual(failed(checks), ["7. DELETE /assets/{assets4.data.id}"]);
  assert.deepEqual(rates, { rounds_passed: [false] });
  assert.match(
    said,
    new RegExp(`^Not deleted: step 7, DELETE /assets/${UUID}, got 500\\.$`, "u")
  );
  assert.equal(site.left().length, 1);
  assert.match(itemAt(site.calls, 7).path, /^\/rooms\//u);
});

test("when a step and a call of the clean-up fail, both are told", async () => {
  const { checks, said } = await refusing({
    "GET /rooms/": 500,
    "DELETE /rooms": 500,
  });

  assert.equal(failed(checks).length, 2);
  assert.match(said, /Not deleted: step 8, DELETE /u);
  assert.match(said, /Step 5\. GET \/rooms\/\{rooms3\.data\.id\}: got 500\.$/u);
});

test("no message holds the address of a call, a secret or the answer of the server", async () => {
  const { said } = await refusing({ "POST /": 500 });
  const query = loadScript([
    call(1, "GET", "/list?api_key=marker-key-123456&q=x"),
  ]);
  const { said: noAnswer, checks } = await play(query, {
    env: { BASE_URL: "http://127.0.0.1:1", QADADDY_API_KEY: PASSWORD },
  });

  assert.equal(said, "Step 1. POST /sign-in: got 500.");
  assert.match(
    noAnswer,
    /^Step 1\. GET \/list: got no answer \(dial tcp.*\)\.$/u
  );
  assert.deepEqual(failed(checks), ["1. GET /list"]);
  for (const text of [said, noAnswer]) {
    assert.doesNotMatch(text, new RegExp(`${TOKEN}|${PASSWORD}|https?:`, "u"));
  }
});

test("a step whose answer lacks what a later step sends has failed, and nothing is sent with an empty id", async () => {
  const calls: string[] = [];
  const base = await serve(({ method, path }) => {
    calls.push(`${method} ${path}`);
    return { status: 201, body: { data: {} } };
  });

  const { checks, said } = await play(
    loadScript([note(1), call(2, "GET", `/notes/${NOTE}`)]),
    { env: { BASE_URL: base } }
  );

  assert.deepEqual(calls, ["POST /notes"]);
  assert.deepEqual(failed(checks), ["1. POST /notes"]);
  assert.equal(
    said,
    "Step 1. POST /notes: the answer has no data.id, which step 2 sends."
  );
});

test("a record is deleted also when the answer that made it lacks another value that a later step sends", async () => {
  const calls: string[] = [];
  const base = await serve(({ method, path }) => {
    calls.push(`${method} ${path}`);
    return { status: 201, body: { data: { id: ROOM } } };
  });

  await play(
    loadScript(
      [
        note(1),
        call(2, "GET", "/tags?tag=tag-12345678"),
        call(3, "DELETE", `/notes/${NOTE}`),
      ],
      { cleanUp: [3] }
    ),
    { env: { BASE_URL: base } }
  );

  assert.deepEqual(calls, ["POST /notes", `DELETE /notes/${ROOM}`]);
});

test("a record that was perhaps not made by this round is not deleted, and the round says so", async () => {
  const calls: string[] = [];
  const base = await serve(({ method, path }) => {
    calls.push(`${method} ${path}`);
    return { status: 200, body: { data: { id: ROOM } } };
  });

  const { said, rates } = await play(
    loadScript([note(1), call(2, "DELETE", `/notes/${NOTE}`)], {
      cleanUp: [2],
    }),
    { env: { BASE_URL: base } }
  );

  assert.deepEqual(calls, ["POST /notes"]);
  assert.match(said, /^Not deleted: step 2, /u);
  assert.deepEqual(rates, { rounds_passed: [false] });
});

/** A write that sends the token of the answer before it, and gets a new one. A DELETE names its record in its body too. */
const renewing = (second: number, method: string, path: string, id: string) =>
  call(second, method, path, {
    headers: { "X-CSRF-Token": `marker-token-${second - 1}23456` },
    body: method === "POST" ? { name: "Clock" } : { id },
    status: method === "POST" ? 201 : 200,
    response: { data: { id }, csrfToken: `marker-token-${second}23456` },
  });

test("a call of the clean-up sends the newest token of its round, also one from the answer to the call before it, and its body has the new id", async () => {
  const site = makeSite({ needsToken: true, renewsToken: true });
  const base = await serve(({ method, path, headers, text }) =>
    site.reply({ method, path, headers, text })
  );

  const { said, checks } = await play(
    loadScript(
      [
        call(1, "GET", "/csrf", {
          response: { data: { csrfToken: "marker-token-123456" } },
        }),
        renewing(2, "POST", "/rooms", ROOM),
        renewing(3, "POST", "/notes", NOTE),
        renewing(4, "DELETE", `/notes/${NOTE}`, NOTE),
        renewing(5, "DELETE", `/rooms/${ROOM}`, ROOM),
      ],
      { cleanUp: [4, 5] }
    ),
    { env: { BASE_URL: base } }
  );

  assert.equal(said, "");
  assert.deepEqual([checks.length, failed(checks)], [5, []]);
  assert.deepEqual(site.left(), [`/rooms/${OLD}`]);
  for (const { path, text } of site.sent.slice(3)) {
    assert.deepEqual(parse(text), { id: path.split("/").at(-1) });
  }
});

for (const [what, recorded, got, passes] of [
  ["its recorded status, also when that is an error", 404, 404, true],
  ["another success", 200, 204, true],
  ["a success in place of a recorded error", 404, 200, true],
  ["another error", 404, 500, false],
  [
    "a redirect, perhaps to the sign-in, in place of a success",
    200,
    302,
    false,
  ],
  ["a success after it got no answer in the recording", 0, 200, true],
] satisfies [string, number, number, boolean][]) {
  test(`a step ${passes ? "passes" : "fails"} with ${what}`, async () => {
    const base = await serve(() => ({
      status: got,
      headers: { Location: "/sign-in" },
    }));

    const { checks, sent } = await play(
      loadScript([call(1, "GET", "/a", { status: recorded })]),
      { env: { BASE_URL: base } }
    );

    assert.deepEqual(checks, [{ name: "1. GET /a", passed: passes }]);
    assert.deepEqual(
      sent.map(({ isExpected }) => isExpected),
      [passes]
    );
  });
}

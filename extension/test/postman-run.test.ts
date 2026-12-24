// How a run of the collection goes: what stops it, what is not sent then, and what the clean-up still does.
// Each test runs the collection on the stand-ins for both tools.

import assert from "node:assert/strict";
import { test } from "node:test";

import { addEvents } from "../lib/actions.ts";
import { chainOf } from "../lib/recording.ts";
import type { Entry } from "../lib/types.ts";
import { ASSET, CHAIN, NOTE, OLD, ROOM, TOKEN } from "./clean-up-shared.ts";
import { makeSite } from "./clean-up-site.ts";
import type { Rules } from "./clean-up-site.ts";
import { get, harEntry, loadCsrfEntries, parse } from "./helpers.ts";
import { collectionOf, pathOf, ran, variablesIn } from "./postman-shared.ts";
import { TOOLS, playCollection } from "./postman-stand-in.ts";
import type { Tool } from "./postman-stand-in.ts";
import { API, post } from "./redact-shared.ts";
import { NAME, call, typing } from "./unique-shared.ts";

const CLEANING = ["4:DELETE", "5:DELETE"];
/** Runs the chain that makes a room and an asset against a site with these rules. */
const onSite = async (
  tool: Tool,
  rules: Rules = {},
  {
    entries = CHAIN,
    cleanUp = CLEANING,
  }: { entries?: Entry[]; cleanUp?: string[] } = {}
) => {
  const site = makeSite(rules);
  const { text } = collectionOf(entries, { cleanUp });
  const played = await playCollection(text, {
    tool,
    reply: ({ method, url, headers, body }) =>
      site.reply({
        method,
        path: new URL(url).pathname,
        headers,
        text: body ?? "",
      }),
  });
  return { ...played, calls: site.calls, left: site.left() };
};
const chainOfAll = (entries: Entry[]) =>
  chainOf({ entries, origins: [], untickedLinks: [] });
const parsed = (text: string): unknown => {
  try {
    return parse(text);
  } catch {
    return text;
  }
};
const SESSION = { "Set-Cookie": "sid=marker-cookie; Path=/" };
const LOGIN = post("/login", {
  email: "a@b.test",
  password: "marker-password",
});

/** Whether a call that was recorded with one status passes with another one. */
const passesWith = async (
  tool: Tool,
  recorded: number,
  got: number
): Promise<boolean> => {
  const { text } = collectionOf([call(1, "GET", "/a", { status: recorded })]);
  const { isPassed } = await ran(text, tool, [{ status: got, body: {} }]);
  return isPassed;
};

for (const tool of TOOLS) {
  test(`${tool}: a chain on a site that gives new ids passes, and each call has the new id`, async () => {
    const { isPassed, calls, left } = await onSite(tool, {
      ids: [NOTE, "asset-new-1"],
    });

    assert.equal(isPassed, true);
    assert.deepEqual(calls, [
      "GET /rooms",
      "POST /rooms",
      "POST /assets",
      `GET /rooms/${NOTE}`,
      "DELETE /assets/asset-new-1",
      `DELETE /rooms/${NOTE}`,
    ]);
    assert.deepEqual(left, [`/rooms/${OLD}`]);
  });

  test(`${tool}: a second run starts anew: its requests never have an id of the first one`, async () => {
    const { text } = collectionOf(CHAIN.slice(1, 4));
    const site = makeSite({ ids: [ROOM, ASSET] });
    const reply = ({
      method,
      url,
      headers,
    }: Parameters<Parameters<typeof playCollection>[1]["reply"]>[0]) =>
      site.reply({ method, path: new URL(url).pathname, headers, text: "{}" });

    const first = await playCollection(text, { tool, reply });
    const again = await playCollection(text, {
      tool,
      reply: () => ({ status: 500, body: {} }),
      set: first.written,
    });

    assert.equal(first.isPassed, true);
    assert.deepEqual(
      again.sent.map(({ method }) => method),
      ["POST"]
    );
  });

  // ---------- an empty variable ----------

  test(`${tool}: a secret that the person empties stops the run before its first request, and the message names each one`, async () => {
    const { text } = collectionOf([
      call(0, "GET", "/start"),
      LOGIN,
      harEntry({ url: `${API}/me?api_key=marker-key-1`, second: 3 }),
    ]);

    const { sent, failures } = await ran(text, tool, [], {
      set: { QADADDY_PASSWORD: "", QADADDY_API_KEY: "" },
    });

    assert.deepEqual(sent, []);
    assert.equal(failures.length, 1);
    assert.match(
      failures[0] ?? "",
      /Not sent: no value for QADADDY_PASSWORD, QADADDY_API_KEY\./u
    );
  });

  test(`${tool}: a request that is sent by hand without its id, its secret or its address is not sent`, async () => {
    const { text } = collectionOf([
      ...CHAIN.slice(1, 4),
      post("/login", { password: "marker-password" }, { second: 9 }),
    ]);

    const byHand = await ran(text, tool, [], {
      only: [2, 3],
      set: { QADADDY_PASSWORD: "" },
    });
    const homeless = await ran(text, tool, [], {
      only: [2],
      set: { rooms1_data_id: "x", BASE_URL: "" },
    });

    assert.deepEqual([...byHand.sent, ...homeless.sent], []);
    assert.match(byHand.failures[0] ?? "", /no value for rooms1_data_id\./u);
    assert.match(byHand.failures[1] ?? "", /no value for QADADDY_PASSWORD\./u);
    assert.match(homeless.failures[0] ?? "", /no value for BASE_URL\./u);
  });

  test(`${tool}: requests that are sent by hand one after the other give their ids on`, async () => {
    const { text } = collectionOf(CHAIN.slice(1, 4));

    const { sent, isPassed } = await ran(
      text,
      tool,
      [
        { status: 201, body: { data: { id: "room-new-1" } } },
        { status: 200, body: {} },
      ],
      { only: [0, 2] }
    );

    assert.equal(isPassed, true);
    assert.equal(sent.map(pathOf).at(-1), "/rooms/room-new-1");
  });

  // ---------- an answer that stops the chain ----------

  test(`${tool}: an answer without a needed id fails with the name of the field, and nothing is sent after it`, async () => {
    for (const body of [
      {},
      { data: { id: "" } },
      { data: { id: null } },
      { data: { id: { a: 1 } } },
      { data: { id: ".." } },
      { data: { id: "a\nb" } },
      { data: { id: "{{QADADDY_PASSWORD}}" } },
      "no JSON",
      null,
    ]) {
      const { text } = collectionOf(CHAIN.slice(1, 4));

      const { sent, failures } = await ran(text, tool, [{ status: 201, body }]);

      assert.equal(sent.length, 1);
      assert.equal(failures.length, 1);
      assert.match(
        failures[0] ?? "",
        /The answer has no usable data\.id, which steps 2 and 3 send/u
      );
    }
  });

  test(`${tool}: another status than the recorded one fails, and nothing is sent after it`, async () => {
    for (const status of [200, 302, 404, 500]) {
      const { text } = collectionOf(CHAIN.slice(1, 4));

      const { sent, failures } = await ran(text, tool, [
        { status, body: { data: { id: ROOM } } },
      ]);

      assert.equal(sent.length, 1);
      assert.deepEqual(failures, [
        `The status is 201, as recorded: got ${status}`,
      ]);
    }
  });

  test(`${tool}: a recorded refusal passes with its status, and a redirect or a 304 with a success too`, async () => {
    assert.equal(await passesWith(tool, 404, 404), true);
    assert.equal(await passesWith(tool, 404, 200), false);
    assert.equal(await passesWith(tool, 302, 302), true);
    assert.equal(await passesWith(tool, 302, 200), true);
    assert.equal(await passesWith(tool, 302, 301), false);
    assert.equal(await passesWith(tool, 304, 200), true);
    assert.equal(await passesWith(tool, 0, 204), true);
    assert.equal(await passesWith(tool, 0, 500), false);
  });

  test(`${tool}: a request that gets no answer ends the chain, also when the next one needs nothing from it`, async () => {
    const { text } = collectionOf([
      call(1, "GET", "/a"),
      call(2, "GET", "/b"),
      call(3, "GET", "/c"),
    ]);

    const { sent, failures } = await ran(text, tool, [
      { status: 200, body: {} },
      null,
    ]);

    assert.deepEqual(sent.map(pathOf), ["/a", "/b"]);
    assert.ok(failures.length > 0);
  });

  test(`${tool}: a request without an answer can be sent again by hand, and then the chain goes on`, async () => {
    const { text } = collectionOf([
      call(1, "GET", "/a"),
      call(2, "GET", "/b"),
      call(3, "GET", "/c"),
    ]);
    const ok = { status: 200, body: {} };

    const { sent } = await ran(text, tool, [ok, null, ok, ok], {
      only: [0, 1, 1, 2],
    });

    assert.deepEqual(sent.map(pathOf), ["/a", "/b", "/b", "/c"]);
  });

  // ---------- the clean-up ----------

  test(`${tool}: after a failed step the clean-up deletes what this run made, and skips what it did not`, async () => {
    const atAsset = await onSite(tool, { refuse: { "POST /assets": 500 } });
    const atRoom = await onSite(tool, { refuse: { "GET /rooms/": 500 } });

    // One failure: that nothing was there to delete is none.
    assert.deepEqual(atAsset.failures.length, 1, atAsset.failures.join("\n"));
    assert.deepEqual(atAsset.left, [`/rooms/${OLD}`]);
    assert.equal(
      atAsset.calls.some((one) => one.startsWith("DELETE /assets")),
      false
    );
    assert.equal(atRoom.isPassed, false);
    assert.deepEqual(atRoom.left, [`/rooms/${OLD}`]);
  });

  test(`${tool}: a run that fails at its first request deletes nothing with an id that an older run left in the variables`, async () => {
    const { text, file } = collectionOf(CHAIN, { cleanUp: CLEANING });
    const ids = Object.keys(variablesIn(file)).filter((name) =>
      name.endsWith("_id")
    );

    const { sent } = await ran(text, tool, [{ status: 500, body: {} }], {
      set: Object.fromEntries(ids.map((name) => [name, "older-id-1234"])),
    });

    assert.ok(ids.length >= 2);
    assert.equal(sent.length, 1);
  });

  test(`${tool}: a clean-up call that fails is told, and the next one is still sent`, async () => {
    const { failures, calls } = await onSite(tool, {
      refuse: { "DELETE /assets": 500 },
    });

    assert.deepEqual(failures, ["The record is deleted: got 500"]);
    assert.match(calls.at(-1) ?? "", /^DELETE \/rooms/u);
  });

  test(`${tool}: an id of a step that was not answered with 201 Created is never deleted`, async () => {
    const { calls, left } = await onSite(tool, { created: 200 });

    assert.equal(
      calls.some((one) => one.startsWith("DELETE")),
      false
    );
    assert.equal(left.length, 2);
  });

  test(`${tool}: an id that has signs of an address is encoded in a clean-up call`, async () => {
    const { calls } = await onSite(tool, {
      ids: ["../../users/1", "a/b?c"],
    });

    assert.deepEqual(
      calls.filter((one) => one.startsWith("DELETE")),
      ["DELETE /assets/a%2Fb%3Fc", "DELETE /rooms/..%2F..%2Fusers%2F1"]
    );
  });

  test(`${tool}: the clean-up sends the newest token when the site gives a new one with each write`, async () => {
    const headers = { "X-CSRF-Token": TOKEN };
    const later = "marker-token-789012";
    const last = "marker-token-345678";
    const renewing = [
      call(1, "GET", "/csrf", { response: { data: { csrfToken: TOKEN } } }),
      call(2, "POST", "/rooms", {
        body: {},
        status: 201,
        headers,
        response: { data: { id: ROOM }, csrfToken: later },
      }),
      call(3, "POST", "/assets", {
        body: { roomId: ROOM },
        status: 201,
        headers: { "X-CSRF-Token": later },
        response: { data: { id: ASSET }, csrfToken: last },
      }),
      call(4, "DELETE", `/assets/${ASSET}`, {
        headers: { "X-CSRF-Token": last },
        response: { data: {}, csrfToken: "marker-token-567890" },
      }),
      call(5, "DELETE", `/rooms/${ROOM}`, {
        headers: { "X-CSRF-Token": "marker-token-567890" },
      }),
    ];
    const rules = { needsToken: true, renewsToken: true };
    const options = { entries: renewing, cleanUp: ["3:DELETE", "4:DELETE"] };

    const whole = await onSite(tool, rules, options);
    const broken = await onSite(
      tool,
      { ...rules, refuse: { "POST /assets": 500 } },
      options
    );

    assert.deepEqual(whole.failures, []);
    assert.deepEqual(whole.left, [`/rooms/${OLD}`]);
    assert.deepEqual(broken.left, [`/rooms/${OLD}`]);
  });

  // ---------- cookies and tokens ----------

  test(`${tool}: a CSRF token from a cookie is a variable, and one from an answer travels`, async () => {
    const fromCookie = collectionOf([
      call(1, "GET", "/page", {
        responseHeaders: {
          "Set-Cookie": "XSRF-TOKEN=marker-csrf-123456; Path=/",
        },
      }),
      call(2, "POST", "/rooms", {
        body: {},
        headers: { "X-XSRF-TOKEN": "marker-csrf-123456" },
      }),
    ]);
    assert.equal(
      variablesIn(fromCookie.file).QADADDY_X_XSRF_TOKEN,
      "marker-csrf-123456"
    );

    const { sent } = await onSite(
      tool,
      { needsToken: true, hasCookies: true },
      {
        entries: [
          call(1, "GET", "/csrf", {
            response: { data: { csrfToken: TOKEN } },
            responseHeaders: { "Set-Cookie": `sid=${TOKEN}; Path=/` },
          }),
          call(2, "POST", "/rooms", {
            body: {},
            status: 201,
            headers: { "X-CSRF-Token": TOKEN, Cookie: `sid=${TOKEN}` },
            response: {},
          }),
        ],
        cleanUp: [],
      }
    );
    const last = sent.at(-1);
    assert.match(last?.headers["X-CSRF-Token"] ?? "", /^token-/u);
    assert.equal(last?.headers.Cookie, `sid=${last?.headers["X-CSRF-Token"]}`);
  });

  test(`${tool}: a session cookie that the person gives is sent as it is, also after the site set another one`, async () => {
    const { text } = collectionOf([
      call(1, "GET", "/a", { headers: { Cookie: "sid=marker-cookie" } }),
      call(2, "GET", "/b", { headers: { Cookie: "sid=marker-cookie" } }),
    ]);

    const { sent } = await ran(
      text,
      tool,
      [
        { status: 200, body: {}, cookie: "other=1; Path=/" },
        { status: 200, body: {} },
      ],
      { set: { QADADDY_COOKIE: "sid=mine" } }
    );

    assert.deepEqual(
      sent.map(({ headers }) => headers.Cookie),
      ["sid=mine", "sid=mine"]
    );
  });

  test(`${tool}: a run starts without the cookies of an older one, and says so when the tool does not allow that`, async () => {
    const { text } = collectionOf([
      call(1, "GET", "/me", { status: 401 }),
      post("/login", { a: 1 }, { responseHeaders: SESSION, second: 2 }),
      call(3, "GET", "/me"),
    ]);
    const play = (isRefused: boolean) =>
      ran(
        text,
        tool,
        [
          { status: 401, body: {} },
          { status: 200, body: {}, cookie: "sid=new; Path=/" },
          { status: 200, body: {} },
        ],
        {
          older: {
            host: new URL(API).hostname,
            cookie: "sid=older",
            isRefused,
          },
        }
      );

    const { sent, said, isPassed } = await play(false);
    const refused = await play(true);

    assert.deepEqual(
      sent.map(({ headers }) => headers.Cookie),
      [undefined, undefined, "sid=new"]
    );
    assert.deepEqual([said, isPassed], [[], true]);
    assert.match(refused.said.join(","), /cookies of an older run/u);
  });

  test(`${tool}: a run without an address says so, also when the site keeps a session`, async () => {
    const { text } = collectionOf([
      post("/login", { a: 1 }, { responseHeaders: SESSION }),
    ]);

    const { sent, failures } = await ran(text, tool, [], {
      set: { BASE_URL: "" },
    });

    assert.equal(sent.length, 0);
    assert.equal(failures.length, 1);
    assert.match(failures[0] ?? "", /no value for BASE_URL\./u);
  });

  // ---------- which ids can be sent ----------

  test(`${tool}: a later request sends each id that the scripts send too, also 0, and the clean-up deletes none that is no safe id`, async () => {
    const recorded = 4_711_234_567;
    const { text } = collectionOf(
      [
        post("/rooms", {}, { status: 201, response: { id: recorded } }),
        call(2, "POST", `/rooms/${recorded}`, { body: { room: recorded } }),
        call(3, "DELETE", `/rooms/${recorded}`),
      ],
      { cleanUp: ["2:DELETE"] }
    );
    const sentWith = async (id: unknown): Promise<string[]> => {
      const { sent, failures } = await ran(text, tool, [
        { status: 201, body: { id } },
        { status: 200, body: {} },
        { status: 200, body: {} },
      ]);
      assert.deepEqual(failures, [], String(id));
      return sent
        .slice(1)
        .map((one) => `${one.method} ${pathOf(one)} ${one.body ?? ""}`.trim());
    };

    assert.deepEqual(await sentWith(0), ['POST /rooms/0 {"room":0}']);
    assert.deepEqual(await sentWith(-7), ['POST /rooms/-7 {"room":-7}']);
    assert.deepEqual(await sentWith(1.5), ['POST /rooms/1.5 {"room":1.5}']);
    assert.deepEqual(await sentWith(7), [
      'POST /rooms/7 {"room":7}',
      "DELETE /rooms/7",
    ]);
  });

  test(`${tool}: an answer whose id is nothing, no id at all or one that JSON has rounded ends the chain`, async () => {
    const { text } = collectionOf([
      call(1, "GET", "/rooms", { response: { id: ROOM } }),
      call(2, "GET", `/rooms/${ROOM}`),
    ]);

    for (const id of [null, "", {}, [], "..", "{{$guid}}", 2 ** 60, "\uD800"]) {
      const { sent, isPassed } = await ran(text, tool, [
        { status: 200, body: { id } },
      ]);

      assert.deepEqual([sent.length, isPassed], [1, false], String(id));
    }
  });

  // ---------- new in each run ----------

  test(`${tool}: a ticked value has an ending that is new in each run and the same in each request`, async () => {
    const entries = [
      call(1, "POST", "/rooms", { body: { name: NAME } }),
      call(2, "GET", `/rooms?name=${encodeURIComponent(NAME)}`),
      call(3, "GET", `/rooms/${encodeURIComponent(NAME)}`),
    ];
    const { text } = collectionOf(entries, {
      actions: addEvents([], typing(NAME)),
      uniqueValues: [NAME],
    });
    const run = async () => {
      const ok = { status: 200, body: {} };
      const { sent, said } = await ran(text, tool, [ok, ok, ok]);
      const name = String(get(parse(sent[0]?.body ?? ""), "name"));
      assert.match(name, /^Board room qadaddy-[0-9a-f]{6}$/u);
      assert.deepEqual(sent.slice(1).map(pathOf), [
        `/rooms?name=${encodeURIComponent(name)}`,
        `/rooms/${encodeURIComponent(name)}`,
      ]);
      assert.ok(said.some((line) => line.includes(name.slice(11))));
      return name;
    };

    assert.notEqual(await run(), await run());
  });

  test(`${tool}: an Idempotency-Key is new in each run, and the same for a call that the page sent again`, async () => {
    const key = "0f8fad5b-d9cb-469f-a165-70867728950e";
    const { text } = collectionOf([
      post(
        "/pay",
        { n: 1 },
        { headers: { "Idempotency-Key": key }, second: 1 }
      ),
      post(
        "/pay",
        { n: 1 },
        { headers: { "Idempotency-Key": key }, second: 2 }
      ),
    ]);
    const run = async () => {
      const ok = { status: 200, body: {} };
      const { sent } = await ran(text, tool, [ok, ok]);
      const [one, two] = sent.map(({ headers }) => headers["Idempotency-Key"]);
      assert.equal(one, two);
      assert.match(one ?? "", /^[0-9a-f-]{36}$/u);
      return one;
    };

    assert.doesNotMatch(text, new RegExp(key, "u"));
    assert.notEqual(await run(), await run());
  });

  test(`${tool}: the demo chain with a sign-in and a CSRF token passes against a site that answers as recorded`, async () => {
    const entries = loadCsrfEntries();
    const { text, count } = collectionOf(entries);
    const { steps } = chainOfAll(entries);

    const { failures, sent } = await ran(
      text,
      tool,
      steps
        .filter(({ leftOut }) => !leftOut)
        .map(({ status, responseBody }) => ({
          status,
          body: parsed(responseBody ?? ""),
        })),
      { set: { QADADDY_PASSWORD: "given" } }
    );

    assert.deepEqual(failures, []);
    assert.equal(sent.length, count);
  });
}

test("what a run of Bruno saves is never written into its files, because it can be a token", async () => {
  const { text } = collectionOf(CHAIN);
  const site = makeSite();

  const { written } = await playCollection(text, {
    tool: "bruno",
    reply: ({ method, url, headers }) =>
      site.reply({ method, path: new URL(url).pathname, headers, text: "{}" }),
  });

  assert.deepEqual(written, {});
});

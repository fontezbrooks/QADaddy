// End-to-end: one round of one user of the load test is the recorded chain, and no two rounds share anything. The script runs in Node with a
// stand-in for k6 against a site on this computer. A run with the real k6 is in docs/outputs.md.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, test } from "node:test";

import { generateK6 } from "../lib/k6.ts";
import { chainOf, valuesOf } from "../lib/recording.ts";
import { VALUES_FILE } from "../lib/saved-values.ts";
import { ASSET, NOTE, ROOM } from "./clean-up-shared.ts";
import { failureOf, get, harEntry, itemAt, parse } from "./helpers.ts";
import {
  CLEAN_UP,
  MAIL,
  PASSWORD,
  SECRETS,
  SHOP,
  loadScript,
  makeShop,
  serve,
  stopSites,
} from "./k6-shared.ts";
import type { SiteCall } from "./k6-shared.ts";
import { play } from "./k6-stand-in.ts";
import { CASES } from "./session-shared.ts";
import { call } from "./unique-shared.ts";

afterEach(stopSites);

const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/u;
const isUnique = (values: unknown[]): boolean =>
  new Set(values).size === values.length;

/** A site that writes down what it got, and makes a record with a new id for each POST. */
const noting = async () => {
  const calls: SiteCall[] = [];
  const base = await serve((one) => {
    calls.push(one);
    return one.method === "POST"
      ? { status: 201, body: { id: randomUUID() } }
      : { status: 200 };
  });
  return { base, calls };
};

test("one round sends the whole chain in its order: the sign-in, the steps with the ids of this round, and then the marked clean-up", async () => {
  const site = makeShop();
  const base = await serve(site.reply);

  const { checks, said } = await play(loadScript(SHOP, { cleanUp: CLEAN_UP }), {
    env: { BASE_URL: base, ...SECRETS },
  });

  const asset = itemAt(site.calls, 3);
  const read = itemAt(site.calls, 4);
  const ids = /^\/rooms\/(?<room>.+)$/u.exec(read.path)?.groups;
  const assetId = new URLSearchParams(read.query).get("asset");
  assert.match(String(ids?.room), UUID);
  assert.match(String(assetId), UUID);
  assert.deepEqual(
    site.calls.map(({ method, path }) => `${method} ${path}`),
    [
      "POST /sign-in",
      "GET /csrf",
      "POST /rooms",
      "POST /assets",
      `GET /rooms/${ids?.room}`,
      `PATCH /rooms/${ids?.room}`,
      `DELETE /assets/${assetId}`,
      `DELETE /rooms/${ids?.room}`,
    ]
  );
  assert.deepEqual(parse(itemAt(site.calls, 0).text), {
    email: MAIL,
    password: PASSWORD,
  });
  assert.equal(asset.text, `name=Clock&roomId=${ids?.room}`);
  assert.deepEqual(parse(itemAt(site.calls, 5).text), { assetIds: [assetId] });
  assert.deepEqual(site.left(), []);
  assert.equal(checks.length, 8);
  assert.ok(checks.every(({ passed }) => passed));
  assert.equal(said, "");
});

test("two users at the same time, two rounds each: every round signs in anew, and none sends an id, a cookie or a token of another one", async () => {
  const site = makeShop();
  const base = await serve(site.reply);

  const { checks, rates } = await play(loadScript(SHOP), {
    env: { BASE_URL: base, ...SECRETS },
    users: 2,
    rounds: 2,
  });

  assert.deepEqual(site.foreign, []);
  // One sign-in for each round: the site sees four people.
  assert.equal(new Set(site.calls.map(({ user }) => user)).size, 4);
  assert.ok(
    site.calls
      .filter(({ path }) => path === "/sign-in")
      .every(({ headers }) => headers.cookie === undefined)
  );
  assert.deepEqual(
    [checks.length, checks.every(({ passed }) => passed)],
    [32, true]
  );
  assert.deepEqual(rates, { rounds_passed: [true, true, true, true] });
  for (const { path, query, text } of site.calls) {
    assert.doesNotMatch(
      `${path}${query}${text}`,
      new RegExp(`${ROOM}|${ASSET}`, "u")
    );
  }
});

test("without a mark the recorded DELETE calls stay at their place, and without them the records of each round are left", async () => {
  const site = makeShop();
  const base = await serve(site.reply);

  await play(loadScript(SHOP.slice(0, 6)), {
    env: { BASE_URL: base, ...SECRETS },
    rounds: 3,
  });

  assert.equal(site.left().length, 6);
});

test("a recording without any sign-in needs no variable and sends no cookie", async () => {
  const { base, calls } = await noting();

  await play(
    loadScript([
      call(1, "POST", "/notes", {
        body: { text: "x" },
        status: 201,
        response: { id: NOTE },
      }),
      call(2, "GET", `/notes/${NOTE}`),
    ]),
    { env: { BASE_URL: base } }
  );

  assert.equal(calls.length, 2);
  assert.match(itemAt(calls, 1).path.replace("/notes/", ""), UUID);
  assert.ok(calls.every(({ headers }) => headers.cookie === undefined));
});

const signIn = (second: number, name: string) =>
  call(second, "POST", "/sign-in", {
    body: { email: `${name}@example.com`, password: `marker-${name}-123` },
    responseHeaders: { "Set-Cookie": `sid=${name}; Path=/` },
  });

test("two users in one recording: each signs in with the variables of its own account", async () => {
  const { base, calls } = await noting();

  await play(loadScript([signIn(1, "first"), signIn(2, "second")]), {
    env: {
      BASE_URL: base,
      QADADDY_EMAIL: "a@example.com",
      QADADDY_PASSWORD: "one",
      QADADDY_EMAIL_2: "b@example.com",
      QADADDY_PASSWORD_2: "two",
    },
  });

  assert.deepEqual(
    calls.map(({ text }) => parse(text)),
    [
      { email: "a@example.com", password: "one" },
      { email: "b@example.com", password: "two" },
    ]
  );
});

test("a session that was there before the recording comes from QADADDY_COOKIE, and a cookie of an answer is not sent beside it", async () => {
  const cookies: unknown[] = [];
  const base = await serve(({ headers }) => {
    cookies.push(headers.cookie);
    return { status: 200, headers: { "Set-Cookie": "other=1; Path=/" } };
  });
  const recorded = { headers: { Cookie: "sid=marker-cookie" } };

  await play(
    loadScript([
      call(1, "GET", "/a", recorded),
      call(2, "GET", "/b", recorded),
    ]),
    { env: { BASE_URL: base, QADADDY_COOKIE: "sid=mine" }, rounds: 2 }
  );

  assert.deepEqual(
    cookies,
    Array.from({ length: 4 }, () => "sid=mine")
  );
});

test("two addresses on one host each get only the cookie that they set themselves, as in the TypeScript script", async () => {
  const seen: string[] = [];
  const signsIn = (name: string) =>
    serve(({ path, headers }) => {
      seen.push(`${name} ${path} ${headers.cookie ?? ""}`);
      return path === "/in"
        ? { status: 200, headers: { "Set-Cookie": `sid=${name}; Path=/` } }
        : { status: 200 };
    });
  const env = { BASE_URL: await signsIn("a"), BASE_URL_2: await signsIn("b") };
  const hosts = ["https://a.example.com", "https://b.example.org"];
  const ins = hosts.map((host, index) =>
    harEntry({
      method: "POST",
      url: `${host}/in`,
      second: index + 1,
      body: {},
      responseHeaders: { "Set-Cookie": `sid=marker-${index}; Path=/` },
    })
  );
  const reads = hosts.map((host, index) =>
    harEntry({
      url: `${host}/me`,
      second: index + 3,
      headers: { Cookie: `sid=marker-${index}` },
    })
  );

  const { said } = await play(loadScript([...ins, ...reads]), {
    env,
    rounds: 2,
  });

  const round = ["a /in ", "b /in ", "a /me sid=a", "b /me sid=b"];
  assert.deepEqual(seen, [...round, ...round]);
  assert.equal(said, "");
});

test("a ticked value gets an ending that is new for each user and in each round, and the same at each place of one round", async () => {
  const { base, calls } = await noting();
  const script = loadScript(
    [
      call(1, "POST", "/rooms", { body: { name: "Board room" } }),
      call(2, "GET", "/rooms?name=Board%20room"),
    ],
    { ticked: ["Board room"] }
  );

  const { said } = await play(script, {
    env: { BASE_URL: base },
    users: 2,
    rounds: 3,
  });

  const made = calls
    .filter(({ method }) => method === "POST")
    .map(({ text }) => String(get(parse(text), "name")));
  const read = calls
    .filter(({ method }) => method === "GET")
    .map(({ query }) => new URLSearchParams(query).get("name"));
  assert.equal(made.length, 6);
  assert.ok(isUnique(made), made.join(", "));
  assert.deepEqual(made.toSorted(), read.map(String).toSorted());
  for (const name of made) {
    assert.match(name, /^Board room qadaddy-[\da-f]{8}-[\da-f]{4}$/u);
  }
  assert.equal(said, "");
});

const pay = (second: number) =>
  call(second, "POST", "/pay", {
    headers: { "Idempotency-Key": "11111111-2222-4333-8444-555555555555" },
    body: {},
  });

test("an idempotency key is new in each round, and a call that the page sent again has the same one again", async () => {
  const { base, calls } = await noting();

  await play(loadScript([pay(1), pay(2)]), {
    env: { BASE_URL: base },
    users: 2,
    rounds: 2,
  });

  const keys = calls.map(({ headers }) => headers["idempotency-key"]);
  assert.equal(keys.length, 8);
  assert.equal(new Set(keys).size, 4);
  assert.ok(keys.every((key) => UUID.test(String(key))));
});

test("a redirect is not followed, because the recording holds its target as the next step, and its cookie is kept", async () => {
  const calls: string[] = [];
  const base = await serve(({ method, path, headers }) => {
    calls.push(`${method} ${path} ${headers.cookie ?? ""}`);
    return path === "/in"
      ? {
          status: 302,
          headers: { Location: "/home", "Set-Cookie": "sid=new; Path=/" },
        }
      : { status: 200 };
  });

  const { sent } = await play(
    loadScript([
      call(1, "POST", "/in", {
        body: {},
        status: 302,
        responseHeaders: { "Set-Cookie": "sid=marker-1; Path=/" },
      }),
      call(2, "GET", "/home", { headers: { Cookie: "sid=marker-1" } }),
    ]),
    { env: { BASE_URL: base } }
  );

  assert.deepEqual(calls, ["POST /in ", "GET /home sid=new"]);
  assert.ok(sent.every(({ isExpected }) => isExpected));
});

test("k6 counts the calls of a step under its method and path, with a placeholder for each id and without the query", async () => {
  const site = makeShop();
  const base = await serve(site.reply);

  const { sent, checks } = await play(loadScript(SHOP, { cleanUp: CLEAN_UP }), {
    env: { BASE_URL: base, ...SECRETS },
    rounds: 2,
  });

  const names = [
    "1. POST /sign-in",
    "2. GET /csrf",
    "3. POST /rooms",
    "4. POST /assets",
    "5. GET /rooms/{rooms3.data.id}",
    "6. PATCH /rooms/{rooms3.data.id}",
    "7. DELETE /assets/{assets4.data.id}",
    "8. DELETE /rooms/{rooms3.data.id}",
  ];
  assert.deepEqual(
    sent.map(({ name }) => name),
    [...names, ...names]
  );
  assert.deepEqual(
    checks.map(({ name }) => name),
    [...names, ...names]
  );
});

for (const { what, name, value, recording } of CASES) {
  test(`when ${what}, the load test made in the panel reads the session from ${VALUES_FILE} beside it`, async () => {
    const cookies: unknown[] = [];
    const base = await serve(({ headers }) => {
      cookies.push(headers.cookie);
      return { status: 200, body: { ok: true } };
    });
    const { steps, activeLinks } = chainOf(recording);

    await play(generateK6(steps, activeLinks, { readsValues: true }), {
      env: { BASE_URL: base },
      beside: { [VALUES_FILE]: valuesOf(recording)?.text ?? "" },
    });

    assert.deepEqual(cookies, [`${name}=${value}`, `${name}=${value}`]);
  });
}

test("the load test made in the panel without the file of saved values stops before it sends anything", async () => {
  const cookies: unknown[] = [];
  const base = await serve(({ headers }) => {
    cookies.push(headers.cookie);
    return { status: 200 };
  });
  const { steps, activeLinks } = chainOf(itemAt(CASES, 2).recording);

  const failure = await failureOf(
    play(generateK6(steps, activeLinks, { readsValues: true }), {
      env: { BASE_URL: base },
    })
  );

  assert.ok(String(failure).includes(VALUES_FILE));
  assert.deepEqual(cookies, []);
});

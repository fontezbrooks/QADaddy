// The API of the built site: API keys.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { test, before, after } from "node:test";

import {
  get,
  stringOf as textOf,
  fieldOf,
} from "../../extension/test/helpers.ts";
import {
  errorOf,
  request,
  makeClient,
  fetchCsrfToken,
  clientFor,
  auth,
  signUp,
  CLOCK,
  VIDEO,
} from "./api-client.ts";
import type { Client } from "./api-client.ts";
import { itemOf, itemsOf } from "./reading.ts";
import type { Item } from "./reading.ts";
import { build, start } from "./site.ts";
import type { Site } from "./site.ts";

let dir: string;
let app: Site;
let cookie: string;
let api: Client;

before(async () => {
  dir = mkdtempSync(nodePath.join(tmpdir(), "qadaddy-demo-"));
  if (!process.env.SKIP_BUILD) {
    build(nodePath.join(dir, "build.db"));
  }
  // The rate limit is off: these tests sign up and sign in more often than 3 times in 10 seconds.
  app = await start(nodePath.join(dir, "test.db"), { AUTH_RATE_LIMIT: "off" });
  cookie = await signUp(app.base, "alice@example.com");
  api = await clientFor(app.base, cookie);
});

after(async () => {
  await app?.stop();
  rmSync(dir, { recursive: true, force: true });
});

const createAsset = async (
  body: object = CLOCK,
  client = api
): Promise<Item> => {
  const { status, json } = await client("POST", "/api/assets", body);
  assert.equal(status, 201);
  return itemOf(get(json, "data"));
};

const createRoom = async (name = "Boardroom", client = api): Promise<Item> => {
  const { status, json } = await client("POST", "/api/rooms", { name });
  assert.equal(status, 201);
  return itemOf(get(json, "data"));
};

// ---------- API keys ----------

//
// Better Auth's API key plugin serves create, list and delete under /api/auth/api-key. They take the
// session cookie. The API of this site then takes the key in X-Api-Key in place of the cookie.

const KEY_PATTERN = /^[0-9a-f]{64}$/u;
const UNKNOWN_KEY = "f".repeat(64);
// more than the plugin's default limit of 10 requests a day for one key
const KEY_CALLS_IN_A_ROW = 12;

const createKey = async (
  sessionCookie = cookie,
  name = "Test key"
): Promise<Item & { key: string }> => {
  const result = await auth(
    app.base,
    "/api-key/create",
    { name },
    { Cookie: sessionCookie }
  );
  assert.equal(
    result.status,
    200,
    `no API key: ${JSON.stringify(result.json)}`
  );
  return {
    ...itemOf(result.json),
    key: textOf(get(result.json, "key"), "the key"),
  };
};

const revokeKey = (keyId: string, sessionCookie = cookie) =>
  auth(app.base, "/api-key/delete", { keyId }, { Cookie: sessionCookie });

/** Sends the key, with no cookie and no CSRF token. `extra` adds headers. */
const keyClient =
  (key: string, extra: Record<string, string> = {}, base = app.base): Client =>
  (method, path, body) =>
    request(base, method, path, body, { "X-Api-Key": key, ...extra });

test("a signed-in user creates an API key, which is returned once and never listed", async () => {
  const created = await createKey(cookie, "Shown once");

  // 64 hex characters: 12 or more URL-safe characters with a letter and a digit, so the recorder links it.
  assert.match(created.key, KEY_PATTERN);
  assert.equal(created.name, "Shown once");
  const list = await request(
    app.base,
    "GET",
    "/api/auth/api-key/list",
    undefined,
    { Cookie: cookie }
  );
  assert.equal(list.status, 200);
  assert.ok(
    itemsOf(get(list.json, "apiKeys")).some(
      (item) => item.id === created.id && item.name === "Shown once"
    )
  );
  assert.ok(
    !JSON.stringify(list.json).includes(created.key),
    "the list does not hold the key"
  );
  assert.equal(
    await fieldOf(
      auth(app.base, "/api-key/create", { name: "No session" }),
      "status"
    ),
    401
  );
});

test("an API key with no cookie reads and writes its owner's data, and needs no CSRF token", async () => {
  const withKey = keyClient(await fieldOf(createKey(), "key"));

  const asset = await withKey("POST", "/api/assets", CLOCK);
  const room = await withKey("POST", "/api/rooms", { name: "Made with a key" });
  const added = await withKey(
    "POST",
    `/api/rooms/${get(room.json, "data", "id")}/assets`,
    { assetId: get(asset.json, "data", "id") }
  );

  assert.deepEqual([asset.status, room.status, added.status], [201, 201, 201]);
  assert.deepEqual(asset.setCookie, [], "a key does not start a session");
  assert.deepEqual(
    get(
      await fieldOf(
        api("GET", `/api/rooms/${get(room.json, "data", "id")}`),
        "json"
      ),
      "data",
      "assetIds"
    ),
    [get(asset.json, "data", "id")]
  );
  assert.equal(
    await fieldOf(
      withKey("DELETE", `/api/rooms/${get(room.json, "data", "id")}`),
      "status"
    ),
    200
  );
  assert.ok(
    itemsOf(
      get(await fieldOf(withKey("GET", "/api/assets"), "json"), "data")
    ).some((item) => item.id === get(asset.json, "data", "id"))
  );
});

test("one key works for many calls in a row", async () => {
  const withKey = keyClient(await fieldOf(createKey(), "key"));

  for (let call = 0; call < KEY_CALLS_IN_A_ROW; call += 1) {
    assert.equal(await fieldOf(withKey("GET", "/api/assets"), "status"), 200);
  }
});

test("an unknown key, an empty key and a revoked key are 401", async () => {
  const created = await createKey();
  const withKey = keyClient(created.key);
  assert.equal(await fieldOf(withKey("GET", "/api/assets"), "status"), 200);

  for (const wrong of [
    UNKNOWN_KEY,
    "",
    created.key.slice(0, -1),
    `${created.key}0`,
  ]) {
    const refused = await keyClient(wrong)("GET", "/api/assets");
    assert.equal(refused.status, 401, `key "${wrong}"`);
    assert.match(errorOf(refused), /API key/u);
  }
  assert.equal(
    await fieldOf(
      keyClient(UNKNOWN_KEY)("POST", "/api/rooms", {
        name: "Unknown key",
      }),
      "status"
    ),
    401
  );

  assert.equal(await fieldOf(revokeKey(created.id), "status"), 200);
  assert.equal(await fieldOf(withKey("GET", "/api/assets"), "status"), 401);
  assert.equal(
    await fieldOf(
      withKey("POST", "/api/rooms", { name: "Revoked key" }),
      "status"
    ),
    401
  );
  assert.ok(
    !itemsOf(get(await fieldOf(api("GET", "/api/rooms"), "json"), "data")).some(
      (room) => String(room.name).endsWith("key")
    ),
    "nothing was created"
  );
});

test("a key sees and changes only its owner's data", async () => {
  const asset = await createAsset(CLOCK);
  const room = await createRoom("Not for other keys");
  const carolCookie = await signUp(app.base, "key-carol@example.com");
  const carol = keyClient(await fieldOf(createKey(carolCookie), "key"));

  assert.deepEqual(
    get(await fieldOf(carol("GET", "/api/assets"), "json"), "data"),
    []
  );
  assert.deepEqual(
    get(await fieldOf(carol("GET", "/api/rooms"), "json"), "data"),
    []
  );
  assert.equal(
    await fieldOf(carol("GET", `/api/assets/${asset.id}`), "status"),
    404
  );
  assert.equal(
    await fieldOf(carol("DELETE", `/api/assets/${asset.id}`), "status"),
    404
  );
  assert.equal(
    await fieldOf(carol("DELETE", `/api/rooms/${room.id}`), "status"),
    404
  );
  const carolAsset = itemOf(
    get(await fieldOf(carol("POST", "/api/assets", VIDEO), "json"), "data")
  );
  assert.equal(
    await fieldOf(
      carol("POST", `/api/rooms/${room.id}/assets`, {
        assetId: carolAsset.id,
      }),
      "status"
    ),
    404
  );

  assert.deepEqual(
    itemsOf(
      get(await fieldOf(carol("GET", "/api/assets"), "json"), "data")
    ).map((item) => item.id),
    [carolAsset.id]
  );
  assert.ok(
    !itemsOf(
      get(await fieldOf(api("GET", "/api/assets"), "json"), "data")
    ).some((item) => item.id === carolAsset.id)
  );
  assert.equal(
    await fieldOf(api("GET", `/api/assets/${asset.id}`), "status"),
    200
  );
});

test("a user cannot list or revoke another user's key", async () => {
  const created = await createKey();
  const erin = await signUp(app.base, "key-erin@example.com");

  const revoked = await revokeKey(created.id, erin);
  const list = await request(
    app.base,
    "GET",
    "/api/auth/api-key/list",
    undefined,
    { Cookie: erin }
  );

  assert.equal(revoked.status, 404);
  assert.deepEqual(get(list.json, "apiKeys"), []);
  assert.equal(
    await fieldOf(keyClient(created.key)("GET", "/api/assets"), "status"),
    200,
    "the key still works"
  );
});

test("the calls that manage keys take the session cookie from this origin only, never a key", async () => {
  const created = await createKey();
  const fromElsewhere = { Cookie: cookie, Origin: "https://other.example" };

  // Better Auth refuses a POST with a cookie from another origin: that is what stands in for the CSRF token here.
  assert.equal(
    await fieldOf(
      auth(app.base, "/api-key/create", { name: "Forged" }, fromElsewhere),
      "status"
    ),
    403
  );
  assert.equal(
    await fieldOf(
      auth(app.base, "/api-key/delete", { keyId: created.id }, fromElsewhere),
      "status"
    ),
    403
  );
  // A key cannot make or list keys.
  assert.equal(
    await fieldOf(
      auth(
        app.base,
        "/api-key/create",
        { name: "By key" },
        { "X-Api-Key": created.key }
      ),
      "status"
    ),
    401
  );
  assert.equal(
    await fieldOf(
      request(app.base, "GET", "/api/auth/api-key/list", undefined, {
        "X-Api-Key": created.key,
      }),
      "status"
    ),
    401
  );

  const list = await request(
    app.base,
    "GET",
    "/api/auth/api-key/list",
    undefined,
    { Cookie: cookie }
  );
  assert.ok(
    itemsOf(get(list.json, "apiKeys")).some((item) => item.id === created.id),
    "the key was not deleted"
  );
  assert.ok(
    !itemsOf(get(list.json, "apiKeys")).some((item) =>
      ["Forged", "By key"].includes(String(item.name))
    ),
    "no key was made"
  );
});

test("a write with the cookie and no key still needs the CSRF token, also for a user who has a key", async () => {
  await createKey();
  const noToken = makeClient(app.base, cookie);
  const roomsBefore = get(
    await fieldOf(api("GET", "/api/rooms"), "json"),
    "data"
  );

  assert.equal(
    await fieldOf(
      noToken("POST", "/api/rooms", { name: "Cookie, no token" }),
      "status"
    ),
    403
  );
  assert.deepEqual(
    get(await fieldOf(api("GET", "/api/rooms"), "json"), "data"),
    roomsBefore
  );
});

test("when a key is sent it decides alone: the cookie next to it is not looked at", async () => {
  const frank = await signUp(app.base, "key-frank@example.com");
  const frankKey = await fieldOf(createKey(frank), "key");
  const roomsBefore = get(
    await fieldOf(api("GET", "/api/rooms"), "json"),
    "data"
  );

  // Alice's cookie with Frank's key and no CSRF token: the room is Frank's, as the key says.
  const made = await keyClient(frankKey, { Cookie: cookie })(
    "POST",
    "/api/rooms",
    { name: "Frank's, by key" }
  );
  // Alice's cookie with a key that does not exist: refused, the cookie does not step in.
  const refused = await keyClient(UNKNOWN_KEY, { Cookie: cookie })(
    "GET",
    "/api/assets"
  );
  // Alice's cookie and her token with a key that does not exist: refused too.
  const refusedWrite = await keyClient(UNKNOWN_KEY, {
    Cookie: cookie,
    "X-CSRF-Token": await fetchCsrfToken(app.base, cookie),
  })("POST", "/api/rooms", { name: "Bad key" });

  assert.equal(made.status, 201);
  assert.deepEqual(
    itemsOf(
      get(
        await fieldOf(keyClient(frankKey)("GET", "/api/rooms"), "json"),
        "data"
      )
    ).map((room) => room.id),
    [get(made.json, "data", "id")]
  );
  assert.equal(refused.status, 401);
  assert.equal(refusedWrite.status, 401);
  assert.deepEqual(
    get(await fieldOf(api("GET", "/api/rooms"), "json"), "data"),
    roomsBefore,
    "nothing changed in the cookie's account"
  );
});

test("there is no CSRF token for a key", async () => {
  const answer = await keyClient(await fieldOf(createKey(), "key"))(
    "GET",
    "/api/csrf"
  );

  assert.equal(answer.status, 400);
  assert.match(errorOf(answer), /API key/u);
});

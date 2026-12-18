// API tests for the demo site, run over real HTTP against `next start`.
// Ported from the tests of the first demo site, which had no sign-in. Its fixed bearer token is now a
// session cookie, and every asset and room belongs to the user who made it.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { test, before, after } from "node:test";

import { get, fieldOf } from "../../extension/test/helpers.ts";
import {
  PASSWORD,
  UNKNOWN_ID,
  UUID_PATTERN,
  errorOf,
  makeClient,
  fetchCsrfToken,
  clientFor,
  auth,
  signUp,
  CLOCK,
  STREAM,
  VIDEO,
} from "./api-client.ts";
import type { Client } from "./api-client.ts";
import { itemOf, itemsOf } from "./reading.ts";
import type { Item } from "./reading.ts";
import { build, start } from "./site.ts";
import type { Site } from "./site.ts";

// The seeded user. Local test credentials, printed in the README; not a secret.
const DEMO_USER = { email: "demo@example.com", password: "demo-password" };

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

// ---------- pages and sign-in ----------

test("serves the sign-in page to anyone and the app page only with a session", async () => {
  const signIn = await fetch(`${app.base}/sign-in`);
  assert.equal(signIn.status, 200);
  assert.match(signIn.headers.get("content-type") ?? "", /text\/html/u);
  assert.match(await signIn.text(), /<title>/u);

  const anonymous = await fetch(`${app.base}/`, { redirect: "manual" });
  assert.equal(anonymous.status, 307);
  assert.match(anonymous.headers.get("location") ?? "", /\/sign-in$/u);

  const home = await fetch(`${app.base}/`, {
    headers: { Cookie: cookie },
    redirect: "manual",
  });
  assert.equal(home.status, 200);
  assert.match(await home.text(), /<title>/u);
});

test("rejects API calls without a valid session cookie", async () => {
  const anonymous = makeClient(app.base, null);
  const missing = await anonymous("GET", "/api/assets");
  assert.equal(missing.status, 401);
  assert.equal(typeof get(missing.json, "error"), "string");
  assert.equal(
    await fieldOf(anonymous("POST", "/api/rooms", { name: "Nope" }), "status"),
    401
  );

  const forged = cookie.replace(/[=].*/u, "=forged-token.forged-signature");
  assert.equal(
    await fieldOf(makeClient(app.base, forged)("GET", "/api/assets"), "status"),
    401
  );
});

test("the seeded demo user signs in and gets an HttpOnly session cookie", async () => {
  const signedIn = await auth(app.base, "/sign-in/email", DEMO_USER);
  assert.equal(signedIn.status, 200);
  assert.match(
    signedIn.setCookie.join("\n"),
    /session_token=[^;]+;.*HttpOnly/iu
  );
  // SameSite=Lax keeps the cookie off cross-site POST and DELETE requests.
  assert.match(
    signedIn.setCookie.join("\n"),
    /session_token=[^;]+;.*SameSite=Lax/iu
  );
  assert.equal(
    await fieldOf(
      makeClient(app.base, signedIn.cookie)("GET", "/api/assets"),
      "status"
    ),
    200
  );

  const wrong = await auth(app.base, "/sign-in/email", {
    ...DEMO_USER,
    password: "wrong-password",
  });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.cookie, "");
});

test("signing out ends the session", async () => {
  const carol = await signUp(app.base, "carol@example.com");
  const client = makeClient(app.base, carol);
  assert.equal(await fieldOf(client("GET", "/api/assets"), "status"), 200);

  assert.equal(
    await fieldOf(auth(app.base, "/sign-out", {}, { Cookie: carol }), "status"),
    200
  );
  assert.equal(await fieldOf(client("GET", "/api/assets"), "status"), 401);
});

// ---------- CSRF token ----------

test("a write without the CSRF token is 403; reads need no token", async () => {
  const noToken = makeClient(app.base, cookie);
  const asset = await createAsset();
  const room = await createRoom("Guarded");
  assert.equal(await fieldOf(noToken("GET", "/api/assets"), "status"), 200);
  assert.equal(
    await fieldOf(noToken("GET", `/api/rooms/${room.id}`), "status"),
    200
  );

  const writes: [method: string, path: string, body?: object][] = [
    ["POST", "/api/assets", CLOCK],
    ["POST", "/api/rooms", { name: "No token" }],
    ["POST", `/api/rooms/${room.id}/assets`, { assetId: asset.id }],
    ["DELETE", `/api/rooms/${room.id}/assets/${asset.id}`],
    ["DELETE", `/api/assets/${asset.id}`],
    ["DELETE", `/api/rooms/${room.id}`],
  ];
  for (const [method, path, body] of writes) {
    const refused = await noToken(method, path, body);
    assert.equal(refused.status, 403, `expected 403 for ${method} ${path}`);
    assert.match(errorOf(refused), /X-CSRF-Token/u);
  }
  assert.deepEqual(
    get(await fieldOf(api("GET", `/api/rooms/${room.id}`), "json"), "data"),
    room,
    "nothing was changed"
  );
  assert.equal(
    await fieldOf(api("GET", `/api/assets/${asset.id}`), "status"),
    200
  );
});

test("the CSRF token is given to a signed-in user only and stays the same for the session", async () => {
  assert.equal(
    await fieldOf(makeClient(app.base, null)("GET", "/api/csrf"), "status"),
    401
  );

  const token = await fetchCsrfToken(app.base, cookie);
  assert.match(token, /^[0-9a-f]{64}$/u);
  assert.equal(await fetchCsrfToken(app.base, cookie), token);
  assert.equal(
    await fieldOf(
      makeClient(app.base, cookie, token)("POST", "/api/rooms", {
        name: "With token",
      }),
      "status"
    ),
    201
  );
});

test("another session's CSRF token, or one that is not a token, is refused", async () => {
  const token = await fetchCsrfToken(app.base, cookie);
  const erinToken = await fetchCsrfToken(
    app.base,
    await signUp(app.base, "erin@example.com")
  );
  assert.notEqual(erinToken, token);

  for (const wrong of [
    erinToken,
    "",
    "nope",
    token.slice(1),
    `${token}0`,
    token.toUpperCase(),
  ]) {
    const refused = await makeClient(app.base, cookie, wrong)(
      "POST",
      "/api/rooms",
      { name: "Wrong token" }
    );
    assert.equal(
      refused.status,
      403,
      `expected 403 for the token ${JSON.stringify(wrong)}`
    );
  }
  assert.ok(
    !itemsOf(get(await fieldOf(api("GET", "/api/rooms"), "json"), "data")).some(
      (room) => room.name === "Wrong token"
    )
  );
});

test("a stale CSRF token, from a session that has ended, is refused in the next session", async () => {
  const email = "frank@example.com";
  const first = await signUp(app.base, email);
  const stale = await fetchCsrfToken(app.base, first);
  assert.equal(
    await fieldOf(
      makeClient(app.base, first, stale)("POST", "/api/rooms", {
        name: "First session",
      }),
      "status"
    ),
    201
  );

  assert.equal(
    await fieldOf(auth(app.base, "/sign-out", {}, { Cookie: first }), "status"),
    200
  );
  const second = await fieldOf(
    auth(app.base, "/sign-in/email", { email, password: PASSWORD }),
    "cookie"
  );
  assert.equal(
    await fieldOf(
      makeClient(app.base, second, stale)("POST", "/api/rooms", {
        name: "Stale token",
      }),
      "status"
    ),
    403
  );

  const current = await fetchCsrfToken(app.base, second);
  assert.notEqual(current, stale);
  assert.equal(
    await fieldOf(
      makeClient(app.base, second, current)("POST", "/api/rooms", {
        name: "Second session",
      }),
      "status"
    ),
    201
  );
});

test("Better Auth's own routes ask for no CSRF token", async () => {
  const grace = await signUp(app.base, "grace@example.com");
  assert.equal(
    await fieldOf(auth(app.base, "/sign-out", {}, { Cookie: grace }), "status"),
    200
  );
});

// ---------- assets ----------

test("creates one asset of each type with a server-generated id", async () => {
  const clock = await createAsset(CLOCK);
  const stream = await createAsset(STREAM);
  const video = await createAsset(VIDEO);

  for (const asset of [clock, stream, video]) {
    assert.match(asset.id, UUID_PATTERN);
  }
  assert.equal(new Set([clock.id, stream.id, video.id]).size, 3);
  assert.equal(clock.timezone, "America/Chicago");
  assert.equal(stream.url, "rtsp://10.0.0.5/stream1");
  assert.equal(video.durationSeconds, 90);
});

test("ignores a client-supplied id and unknown fields", async () => {
  const asset = await createAsset({
    ...CLOCK,
    id: "mine",
    hacked: true,
    userId: "someone-else",
  });
  assert.notEqual(asset.id, "mine");
  assert.equal(asset.hacked, undefined);
  assert.equal(asset.userId, undefined);
});

test("lists assets, filters by type and fetches one by id", async () => {
  const clock = await createAsset(CLOCK);
  const video = await createAsset(VIDEO);

  const all = await api("GET", "/api/assets");
  const ids = new Set(itemsOf(get(all.json, "data")).map((asset) => asset.id));
  assert.ok(ids.has(clock.id) && ids.has(video.id));

  const videos = await api("GET", "/api/assets?type=video");
  assert.ok(itemsOf(get(videos.json, "data")).length > 0);
  assert.ok(
    itemsOf(get(videos.json, "data")).every((asset) => asset.type === "video")
  );

  const one = await api("GET", `/api/assets/${clock.id}`);
  assert.equal(one.status, 200);
  assert.deepEqual(get(one.json, "data"), clock);

  const badFilter = await api("GET", "/api/assets?type=toaster");
  assert.equal(badFilter.status, 400);
});

test("rejects invalid asset input with 400", async () => {
  const invalidBodies = [
    {},
    { type: "toaster", name: "x" },
    { type: "constructor", name: "x" },
    { type: "clock", timezone: "UTC" },
    { type: "clock", name: "   ", timezone: "UTC" },
    { type: "clock", name: "x".repeat(101), timezone: "UTC" },
    { type: "clock", name: "No zone" },
    { type: "clock", name: "Bad zone", timezone: "Mars/Olympus" },
    { type: "ip_stream", name: "No url" },
    { type: "ip_stream", name: "Bad url", url: "not a url" },
    ...["javascript", "data", "file", "ftp"].map((scheme) => ({
      type: "video",
      name: `Bad scheme ${scheme}`,
      url: `${scheme}:alert(1)`,
    })),
    {
      type: "video",
      name: "Bad duration",
      url: "https://example.com/a.mp4",
      durationSeconds: -5,
    },
    {
      type: "video",
      name: "Text duration",
      url: "https://example.com/a.mp4",
      durationSeconds: "long",
    },
    [],
    "just a string",
  ];
  for (const body of invalidBodies) {
    const { status, json } = await api("POST", "/api/assets", body);
    assert.equal(status, 400, `expected 400 for ${JSON.stringify(body)}`);
    assert.equal(typeof get(json, "error"), "string");
  }
});

test("rejects malformed JSON and oversized bodies", async () => {
  const malformed = await api("POST", "/api/assets", '{"type": "clock",');
  assert.equal(malformed.status, 400);

  const oversized = await api("POST", "/api/rooms", {
    name: "x".repeat(200_000),
  });
  assert.equal(oversized.status, 413);
});

// ---------- rooms ----------

test("creates, lists, fetches and deletes rooms", async () => {
  const room = await createRoom("Studio A");
  assert.match(room.id, UUID_PATTERN);
  assert.deepEqual(room.assetIds, []);

  const list = await api("GET", "/api/rooms");
  assert.ok(
    itemsOf(get(list.json, "data")).some((item) => item.id === room.id)
  );

  const one = await api("GET", `/api/rooms/${room.id}`);
  assert.deepEqual(get(one.json, "data"), room);

  const removed = await api("DELETE", `/api/rooms/${room.id}`);
  assert.equal(removed.status, 200);
  assert.equal(get(removed.json, "data", "id"), room.id);
  assert.equal(
    await fieldOf(api("GET", `/api/rooms/${room.id}`), "status"),
    404
  );
});

test("rejects invalid room input with 400", async () => {
  for (const body of [
    {},
    { name: "" },
    { name: 42 },
    { name: "x".repeat(101) },
  ]) {
    const { status } = await api("POST", "/api/rooms", body);
    assert.equal(status, 400, `expected 400 for ${JSON.stringify(body)}`);
  }
});

test("chain: create asset -> create room -> add asset to room", async () => {
  const asset = await createAsset(STREAM);
  const room = await createRoom("Chain room");

  const added = await api("POST", `/api/rooms/${room.id}/assets`, {
    assetId: asset.id,
  });
  assert.equal(added.status, 201);
  assert.deepEqual(get(added.json, "data", "assetIds"), [asset.id]);

  const roomAssets = await api("GET", `/api/rooms/${room.id}/assets`);
  assert.equal(roomAssets.status, 200);
  assert.deepEqual(get(roomAssets.json, "data"), [asset]);

  const fetched = await api("GET", `/api/rooms/${room.id}`);
  assert.deepEqual(get(fetched.json, "data", "assetIds"), [asset.id]);
});

test("one asset can be in several rooms and a room can hold several assets", async () => {
  const clock = await createAsset(CLOCK);
  const video = await createAsset(VIDEO);
  const first = await createRoom("First");
  const second = await createRoom("Second");

  for (const room of [first, second]) {
    assert.equal(
      await fieldOf(
        api("POST", `/api/rooms/${room.id}/assets`, { assetId: clock.id }),
        "status"
      ),
      201
    );
  }
  assert.equal(
    await fieldOf(
      api("POST", `/api/rooms/${first.id}/assets`, { assetId: video.id }),
      "status"
    ),
    201
  );

  assert.deepEqual(
    get(
      await fieldOf(api("GET", `/api/rooms/${first.id}`), "json"),
      "data",
      "assetIds"
    ),
    [clock.id, video.id]
  );
  assert.deepEqual(
    get(
      await fieldOf(api("GET", `/api/rooms/${second.id}`), "json"),
      "data",
      "assetIds"
    ),
    [clock.id]
  );
});

test("adding to a room fails clearly for unknown ids, bad input and duplicates", async () => {
  const asset = await createAsset();
  const room = await createRoom();

  const unknownRoom = await api("POST", `/api/rooms/${UNKNOWN_ID}/assets`, {
    assetId: asset.id,
  });
  assert.equal(unknownRoom.status, 404);
  assert.match(errorOf(unknownRoom), /room/iu);

  const unknownAsset = await api("POST", `/api/rooms/${room.id}/assets`, {
    assetId: UNKNOWN_ID,
  });
  assert.equal(unknownAsset.status, 404);
  assert.match(errorOf(unknownAsset), /asset/iu);

  assert.equal(
    await fieldOf(api("POST", `/api/rooms/${room.id}/assets`, {}), "status"),
    400
  );
  assert.equal(
    await fieldOf(
      api("POST", `/api/rooms/${room.id}/assets`, { assetId: 7 }),
      "status"
    ),
    400
  );

  assert.equal(
    await fieldOf(
      api("POST", `/api/rooms/${room.id}/assets`, { assetId: asset.id }),
      "status"
    ),
    201
  );
  assert.equal(
    await fieldOf(
      api("POST", `/api/rooms/${room.id}/assets`, { assetId: asset.id }),
      "status"
    ),
    409
  );
});

test("removes an asset from a room without deleting the asset", async () => {
  const asset = await createAsset();
  const room = await createRoom();
  await api("POST", `/api/rooms/${room.id}/assets`, { assetId: asset.id });

  const removed = await api(
    "DELETE",
    `/api/rooms/${room.id}/assets/${asset.id}`
  );
  assert.equal(removed.status, 200);
  assert.deepEqual(get(removed.json, "data", "assetIds"), []);
  assert.equal(
    await fieldOf(api("GET", `/api/assets/${asset.id}`), "status"),
    200
  );

  const again = await api("DELETE", `/api/rooms/${room.id}/assets/${asset.id}`);
  assert.equal(again.status, 404);
  assert.equal(
    await fieldOf(
      api("DELETE", `/api/rooms/${UNKNOWN_ID}/assets/${asset.id}`),
      "status"
    ),
    404
  );
});

test("deleting an asset removes it from every room", async () => {
  const asset = await createAsset();
  const keep = await createAsset(VIDEO);
  const room = await createRoom();
  await api("POST", `/api/rooms/${room.id}/assets`, { assetId: asset.id });
  await api("POST", `/api/rooms/${room.id}/assets`, { assetId: keep.id });

  const removed = await api("DELETE", `/api/assets/${asset.id}`);
  assert.equal(removed.status, 200);
  assert.equal(get(removed.json, "data", "id"), asset.id);
  assert.equal(
    await fieldOf(api("GET", `/api/assets/${asset.id}`), "status"),
    404
  );
  assert.deepEqual(
    get(
      await fieldOf(api("GET", `/api/rooms/${room.id}`), "json"),
      "data",
      "assetIds"
    ),
    [keep.id]
  );
});

test("returns 404 for unknown ids and routes, 405 for unsupported methods", async () => {
  assert.equal(
    await fieldOf(api("GET", `/api/assets/${UNKNOWN_ID}`), "status"),
    404
  );
  assert.equal(
    await fieldOf(api("DELETE", `/api/assets/${UNKNOWN_ID}`), "status"),
    404
  );
  assert.equal(
    await fieldOf(api("GET", `/api/rooms/${UNKNOWN_ID}`), "status"),
    404
  );
  assert.equal(
    await fieldOf(api("DELETE", `/api/rooms/${UNKNOWN_ID}`), "status"),
    404
  );
  assert.equal(
    await fieldOf(api("GET", `/api/rooms/${UNKNOWN_ID}/assets`), "status"),
    404
  );
  assert.equal(await fieldOf(api("GET", "/api/nothing"), "status"), 404);
  assert.equal(await fieldOf(api("PUT", "/api/assets", {}), "status"), 405);
});

// ---------- ownership ----------

test("a user cannot see, change or use another user's assets and rooms", async () => {
  const asset = await createAsset(CLOCK);
  const room = await createRoom("Private room");
  await api("POST", `/api/rooms/${room.id}/assets`, { assetId: asset.id });

  const bob = await clientFor(
    app.base,
    await signUp(app.base, "bob@example.com")
  );
  assert.deepEqual(
    get(await fieldOf(bob("GET", "/api/assets"), "json"), "data"),
    []
  );
  assert.deepEqual(
    get(await fieldOf(bob("GET", "/api/rooms"), "json"), "data"),
    []
  );

  assert.equal(
    await fieldOf(bob("GET", `/api/assets/${asset.id}`), "status"),
    404
  );
  assert.equal(
    await fieldOf(bob("DELETE", `/api/assets/${asset.id}`), "status"),
    404
  );
  assert.equal(
    await fieldOf(bob("GET", `/api/rooms/${room.id}`), "status"),
    404
  );
  assert.equal(
    await fieldOf(bob("GET", `/api/rooms/${room.id}/assets`), "status"),
    404
  );
  assert.equal(
    await fieldOf(bob("DELETE", `/api/rooms/${room.id}`), "status"),
    404
  );
  assert.equal(
    await fieldOf(
      bob("DELETE", `/api/rooms/${room.id}/assets/${asset.id}`),
      "status"
    ),
    404
  );

  // Bob's own asset into Alice's room, and Alice's asset into Bob's own room.
  const bobAsset = await createAsset(VIDEO, bob);
  const bobRoom = await createRoom("Bob's room", bob);
  assert.equal(
    await fieldOf(
      bob("POST", `/api/rooms/${room.id}/assets`, {
        assetId: bobAsset.id,
      }),
      "status"
    ),
    404
  );
  assert.equal(
    await fieldOf(
      bob("POST", `/api/rooms/${bobRoom.id}/assets`, {
        assetId: asset.id,
      }),
      "status"
    ),
    404
  );

  assert.deepEqual(
    get(
      await fieldOf(api("GET", `/api/rooms/${room.id}`), "json"),
      "data",
      "assetIds"
    ),
    [asset.id]
  );
  assert.ok(
    !itemsOf(
      get(await fieldOf(api("GET", "/api/assets"), "json"), "data")
    ).some((item) => item.id === bobAsset.id)
  );
});

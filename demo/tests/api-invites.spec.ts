// The API of the built site: sharing a room, and what is kept in the SQLite file.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { test, before, after } from "node:test";

import {
  get,
  stringOf as textOf,
  fieldOf,
} from "../../extension/test/helpers.ts";
import {
  UNKNOWN_ID,
  UUID_PATTERN,
  errorOf,
  request,
  makeClient,
  clientFor,
  auth,
  signUp,
  CLOCK,
  STREAM,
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

/** Sends the key, with no cookie and no CSRF token. `extra` adds headers. */
const keyClient =
  (key: string, extra: Record<string, string> = {}, base = app.base): Client =>
  (method, path, body) =>
    request(base, method, path, body, { "X-Api-Key": key, ...extra });

// ---------- sharing a room ----------

//
// The owner of a room makes an invite, reads it by id and revokes it. Another signed-in user who
// has the invite's id accepts it, and can then read the room until the invite is revoked.

const createInvite = async (roomId: string, client = api): Promise<Item> => {
  const { status, json } = await client("POST", `/api/rooms/${roomId}/invites`);
  assert.equal(status, 201, `no invite: ${JSON.stringify(json)}`);
  return itemOf(get(json, "data"));
};

test("the owner creates an invite for a room, lists it, reads it by id and revokes it", async () => {
  const room = await createRoom("Shared room");
  const other = await createRoom("Other room");

  const invite = await createInvite(room.id);

  assert.match(invite.id, UUID_PATTERN);
  assert.notEqual(invite.id, room.id);
  assert.deepEqual(invite, {
    id: invite.id,
    roomId: room.id,
    acceptedAt: null,
    createdAt: invite.createdAt,
  });
  assert.deepEqual(
    get(
      await fieldOf(
        api("GET", `/api/rooms/${room.id}/invites/${invite.id}`),
        "json"
      ),
      "data"
    ),
    invite
  );
  assert.deepEqual(
    get(
      await fieldOf(api("GET", `/api/rooms/${room.id}/invites`), "json"),
      "data"
    ),
    [invite]
  );
  assert.deepEqual(
    get(
      await fieldOf(api("GET", `/api/rooms/${other.id}/invites`), "json"),
      "data"
    ),
    []
  );
  // The invite is found under its own room only.
  assert.equal(
    await fieldOf(
      api("GET", `/api/rooms/${other.id}/invites/${invite.id}`),
      "status"
    ),
    404
  );
  assert.equal(
    await fieldOf(
      api("DELETE", `/api/rooms/${other.id}/invites/${invite.id}`),
      "status"
    ),
    404
  );

  const revoked = await api(
    "DELETE",
    `/api/rooms/${room.id}/invites/${invite.id}`
  );

  assert.equal(revoked.status, 200);
  assert.deepEqual(get(revoked.json, "data"), { id: invite.id });
  assert.equal(
    await fieldOf(
      api("GET", `/api/rooms/${room.id}/invites/${invite.id}`),
      "status"
    ),
    404
  );
  assert.equal(
    await fieldOf(
      api("DELETE", `/api/rooms/${room.id}/invites/${invite.id}`),
      "status"
    ),
    404
  );
  assert.deepEqual(
    get(
      await fieldOf(api("GET", `/api/rooms/${room.id}/invites`), "json"),
      "data"
    ),
    []
  );
});

test("a room can have several invites, each with its own id, and they go when the room goes", async () => {
  const room = await createRoom("Busy room");

  const [first, second] = [
    await createInvite(room.id),
    await createInvite(room.id),
  ];

  assert.notEqual(first.id, second.id);
  assert.deepEqual(
    itemsOf(
      get(
        await fieldOf(api("GET", `/api/rooms/${room.id}/invites`), "json"),
        "data"
      )
    ).map(({ id }) => id),
    [first.id, second.id]
  );
  await api("DELETE", `/api/rooms/${room.id}`);
  assert.equal(
    await fieldOf(
      api("GET", `/api/rooms/${room.id}/invites/${first.id}`),
      "status"
    ),
    404
  );
});

test("invites fail clearly for unknown ids, and writes with the cookie need the CSRF token", async () => {
  const room = await createRoom("Careful room");
  const invite = await createInvite(room.id);
  const withoutToken = makeClient(app.base, cookie);

  assert.equal(
    await fieldOf(api("POST", `/api/rooms/${UNKNOWN_ID}/invites`), "status"),
    404
  );
  assert.equal(
    await fieldOf(api("GET", `/api/rooms/${UNKNOWN_ID}/invites`), "status"),
    404
  );
  const unknown = await api(
    "GET",
    `/api/rooms/${room.id}/invites/${UNKNOWN_ID}`
  );
  assert.equal(unknown.status, 404);
  assert.match(errorOf(unknown), /Invite not found/u);
  assert.equal(
    await fieldOf(
      api("POST", `/api/rooms/${room.id}/invites/${UNKNOWN_ID}/accept`),
      "status"
    ),
    404
  );
  assert.equal(
    await fieldOf(
      withoutToken("POST", `/api/rooms/${room.id}/invites`),
      "status"
    ),
    403
  );
  assert.equal(
    await fieldOf(
      withoutToken("DELETE", `/api/rooms/${room.id}/invites/${invite.id}`),
      "status"
    ),
    403
  );
  assert.equal(
    await fieldOf(
      withoutToken("POST", `/api/rooms/${room.id}/invites/${invite.id}/accept`),
      "status"
    ),
    403
  );
  assert.equal(
    await fieldOf(
      makeClient(app.base, null)(
        "GET",
        `/api/rooms/${room.id}/invites/${invite.id}`
      ),
      "status"
    ),
    401
  );
  assert.equal(
    await fieldOf(
      api("GET", `/api/rooms/${room.id}/invites/${invite.id}`),
      "status"
    ),
    200,
    "the invite is still there"
  );
});

test("a user cannot create, list, read or revoke invites of another user's room", async () => {
  const room = await createRoom("Guarded room");
  const invite = await createInvite(room.id);
  const heidi = await clientFor(
    app.base,
    await signUp(app.base, "heidi@example.com")
  );
  const heidiRoom = await createRoom("Heidi's room", heidi);

  assert.equal(
    await fieldOf(heidi("POST", `/api/rooms/${room.id}/invites`), "status"),
    404
  );
  assert.equal(
    await fieldOf(heidi("GET", `/api/rooms/${room.id}/invites`), "status"),
    404
  );
  assert.equal(
    await fieldOf(
      heidi("GET", `/api/rooms/${room.id}/invites/${invite.id}`),
      "status"
    ),
    404
  );
  assert.equal(
    await fieldOf(
      heidi("DELETE", `/api/rooms/${room.id}/invites/${invite.id}`),
      "status"
    ),
    404
  );
  // Alice's invite under Heidi's own room.
  assert.equal(
    await fieldOf(
      heidi("GET", `/api/rooms/${heidiRoom.id}/invites/${invite.id}`),
      "status"
    ),
    404
  );
  assert.equal(
    await fieldOf(
      heidi("DELETE", `/api/rooms/${heidiRoom.id}/invites/${invite.id}`),
      "status"
    ),
    404
  );
  assert.equal(
    await fieldOf(
      heidi("POST", `/api/rooms/${heidiRoom.id}/invites/${invite.id}/accept`),
      "status"
    ),
    404
  );

  assert.deepEqual(
    get(
      await fieldOf(api("GET", `/api/rooms/${room.id}/invites`), "json"),
      "data"
    ),
    [invite]
  );
});

test("a second user accepts an invite and can then read the room, and nothing more", async () => {
  const asset = await createAsset(CLOCK);
  const room = await createRoom("Open room");
  await api("POST", `/api/rooms/${room.id}/assets`, { assetId: asset.id });
  const invite = await createInvite(room.id);
  const ivan = await clientFor(
    app.base,
    await signUp(app.base, "ivan@example.com")
  );
  const ivanAsset = await createAsset(STREAM, ivan);

  const accepted = await ivan(
    "POST",
    `/api/rooms/${room.id}/invites/${invite.id}/accept`
  );

  assert.equal(accepted.status, 200);
  assert.deepEqual(get(accepted.json, "data"), {
    ...invite,
    acceptedAt: get(accepted.json, "data", "acceptedAt"),
  });
  assert.ok(
    !Number.isNaN(
      Date.parse(textOf(get(accepted.json, "data", "acceptedAt"), "the time"))
    )
  );
  assert.deepEqual(
    get(
      await fieldOf(
        api("GET", `/api/rooms/${room.id}/invites/${invite.id}`),
        "json"
      ),
      "data"
    ),
    get(accepted.json, "data"),
    "the owner sees it was accepted"
  );
  assert.deepEqual(
    get(
      await fieldOf(ivan("GET", `/api/rooms/${room.id}`), "json"),
      "data",
      "assetIds"
    ),
    [asset.id]
  );
  assert.deepEqual(
    get(
      await fieldOf(ivan("GET", `/api/rooms/${room.id}/assets`), "json"),
      "data"
    ),
    [asset]
  );

  // A guest reads the room. The room is not in the guest's list, and every write is still the owner's.
  assert.deepEqual(
    get(await fieldOf(ivan("GET", "/api/rooms"), "json"), "data"),
    []
  );
  assert.equal(
    await fieldOf(ivan("GET", `/api/assets/${asset.id}`), "status"),
    404
  );
  assert.equal(
    await fieldOf(ivan("DELETE", `/api/rooms/${room.id}`), "status"),
    404
  );
  assert.equal(
    await fieldOf(
      ivan("POST", `/api/rooms/${room.id}/assets`, {
        assetId: ivanAsset.id,
      }),
      "status"
    ),
    404
  );
  assert.equal(
    await fieldOf(
      ivan("DELETE", `/api/rooms/${room.id}/assets/${asset.id}`),
      "status"
    ),
    404
  );
  assert.equal(
    await fieldOf(ivan("POST", `/api/rooms/${room.id}/invites`), "status"),
    404
  );
  assert.equal(
    await fieldOf(ivan("GET", `/api/rooms/${room.id}/invites`), "status"),
    404
  );
  assert.equal(
    await fieldOf(
      ivan("GET", `/api/rooms/${room.id}/invites/${invite.id}`),
      "status"
    ),
    404
  );
  assert.equal(
    await fieldOf(
      ivan("DELETE", `/api/rooms/${room.id}/invites/${invite.id}`),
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
});

test("an invite is accepted once, never by the owner, and revoking it ends the access it gave", async () => {
  const room = await createRoom("One-time room");
  const invite = await createInvite(room.id);
  const judy = await clientFor(
    app.base,
    await signUp(app.base, "judy@example.com")
  );
  const mallory = await clientFor(
    app.base,
    await signUp(app.base, "mallory@example.com")
  );
  const acceptPath = `/api/rooms/${room.id}/invites/${invite.id}/accept`;

  const own = await api("POST", acceptPath);
  assert.equal(own.status, 409);
  assert.match(errorOf(own), /own/u);
  assert.equal(
    await fieldOf(judy("GET", `/api/rooms/${room.id}`), "status"),
    404,
    "knowing the ids is not enough: the invite must be accepted"
  );
  assert.equal(await fieldOf(judy("POST", acceptPath), "status"), 200);
  for (const client of [judy, mallory]) {
    const again = await client("POST", acceptPath);
    assert.equal(again.status, 409);
    assert.match(errorOf(again), /already/u);
  }
  assert.equal(
    await fieldOf(mallory("GET", `/api/rooms/${room.id}`), "status"),
    404
  );
  assert.equal(
    await fieldOf(judy("GET", `/api/rooms/${room.id}`), "status"),
    200
  );

  assert.equal(
    await fieldOf(
      api("DELETE", `/api/rooms/${room.id}/invites/${invite.id}`),
      "status"
    ),
    200
  );

  assert.equal(
    await fieldOf(judy("GET", `/api/rooms/${room.id}`), "status"),
    404
  );
  assert.equal(
    await fieldOf(judy("GET", `/api/rooms/${room.id}/assets`), "status"),
    404
  );
  assert.equal(
    await fieldOf(judy("POST", acceptPath), "status"),
    404,
    "a revoked invite cannot be accepted"
  );
});

test("an API key manages the invites of its owner's rooms, with no CSRF token", async () => {
  const withKey = keyClient(await fieldOf(createKey(), "key"));
  const room = await createRoom("Key room");

  const created = await withKey("POST", `/api/rooms/${room.id}/invites`);

  assert.equal(created.status, 201);
  assert.equal(
    await fieldOf(
      withKey(
        "GET",
        `/api/rooms/${room.id}/invites/${get(created.json, "data", "id")}`
      ),
      "status"
    ),
    200
  );
  assert.equal(
    await fieldOf(
      withKey(
        "DELETE",
        `/api/rooms/${room.id}/invites/${get(created.json, "data", "id")}`
      ),
      "status"
    ),
    200
  );
});

// ---------- storage ----------

test("saves data, sessions and API keys to the SQLite file and loads them after a restart", async () => {
  const dbFile = nodePath.join(dir, "restart.db");
  const first = await start(dbFile);
  let dave: string;
  let asset: Item;
  let room: Item;
  let key: string;
  try {
    dave = await signUp(first.base, "dave@example.com");
    key = textOf(
      get(
        await fieldOf(
          auth(
            first.base,
            "/api-key/create",
            { name: "Kept" },
            { Cookie: dave }
          ),
          "json"
        ),
        "key"
      ),
      "the key"
    );
    const firstApi = await clientFor(first.base, dave);
    asset = itemOf(
      get(await fieldOf(firstApi("POST", "/api/assets", CLOCK), "json"), "data")
    );
    room = itemOf(
      get(
        await fieldOf(
          firstApi("POST", "/api/rooms", { name: "Persistent" }),
          "json"
        ),
        "data"
      )
    );
    await firstApi("POST", `/api/rooms/${room.id}/assets`, {
      assetId: asset.id,
    });
  } finally {
    await first.stop();
  }

  const second = await start(dbFile);
  try {
    const secondApi = makeClient(second.base, dave);
    assert.deepEqual(
      get(
        await fieldOf(secondApi("GET", `/api/assets/${asset.id}`), "json"),
        "data"
      ),
      asset
    );
    assert.deepEqual(
      get(
        await fieldOf(secondApi("GET", `/api/rooms/${room.id}`), "json"),
        "data",
        "assetIds"
      ),
      [asset.id]
    );
    assert.deepEqual(
      get(
        await fieldOf(
          keyClient(key, {}, second.base)("GET", `/api/assets/${asset.id}`),
          "json"
        ),
        "data"
      ),
      asset
    );
  } finally {
    await second.stop();
  }
});

test("refuses to start on a corrupt database file and leaves the file alone", async () => {
  const dbFile = nodePath.join(dir, "corrupt.db");
  const garbage = "this is not a SQLite database\n".repeat(200);
  writeFileSync(dbFile, garbage);

  await assert.rejects(start(dbFile), /database file/iu);
  assert.equal(readFileSync(dbFile, "utf-8"), garbage);
});

// The links of the description: which value of which answer goes into which later call. And the sign-in: what a recording proves of it, and
// what it does not.

import assert from "node:assert/strict";
import { test } from "node:test";

import { chainOf } from "../lib/recording.ts";
import { get, jwt, loadShareEntries } from "./helpers.ts";
import {
  FROM_NETWORK,
  draft,
  draftOf,
  inCall,
  inOrder,
  linksOf,
  read,
} from "./openapi-shared.ts";
import { FORM, post, recordingOf } from "./redact-shared.ts";

const ROOM = "3f0c2a5e-8d41-4b7a-9c66-1e2d3c4b5a69";
const ASSET = "9c66f0c2-a5e8-4d41-8b7a-1e2d3c4b5a69";
const TOKEN = "marker-token-1a2b3c4d5e";

// ---------- links ----------

test("an id of an answer fills the path of a later call", () => {
  const { file, notes } = draft(
    post(
      "/rooms",
      { name: "x" },
      { status: 201, response: { data: { id: ROOM } } }
    ),
    read(`/rooms/${ROOM}`)
  );

  assert.deepEqual(linksOf(file, "post", "/rooms", 201), [
    ["getRoomsByRoomId", { "path.roomId": "$response.body#/data/id" }],
  ]);
  assert.deepEqual(notes, []);
});

test("two ids of one answer are in one link, and those of two answers are in a link each", () => {
  const { file } = draft(
    post("/rooms", {}, { response: { id: ROOM } }),
    post("/assets", {}, { response: { id: ASSET, roomId: ROOM } }),
    read(`/rooms/${ROOM}/assets/${ASSET}`)
  );
  const both = draft(
    read("/first", { response: { room: ROOM, asset: ASSET } }),
    read(`/rooms/${ROOM}/assets/${ASSET}`)
  );
  const target = "getRoomsByRoomIdAssetsByAssetId";

  assert.deepEqual(linksOf(file, "post", "/rooms"), [
    [target, { "path.roomId": "$response.body#/id" }],
  ]);
  assert.deepEqual(linksOf(file, "post", "/assets"), [
    [target, { "path.assetId": "$response.body#/id" }],
  ]);
  assert.deepEqual(linksOf(both.file, "get", "/first"), [
    [
      target,
      {
        "path.assetId": "$response.body#/asset",
        "path.roomId": "$response.body#/room",
      },
    ],
  ]);
});

test("the id that both addresses have goes along, so that the link leads to one record: the room of the new invite", () => {
  const { file } = draft(
    post("/rooms", {}, { response: { id: ROOM } }),
    post(`/rooms/${ROOM}/invites`, {}, { response: { id: ASSET } }),
    read(`/rooms/${ROOM}/invites/${ASSET}`)
  );

  assert.deepEqual(linksOf(file, "post", "/rooms/{roomId}/invites"), [
    [
      "getRoomsByRoomIdInvitesByInviteId",
      {
        "path.inviteId": "$response.body#/id",
        "path.roomId": "$request.path.roomId",
      },
    ],
  ]);
});

test("a value that two addresses share under two names does not go along: a user 7 is no room 7", () => {
  const { file } = draft(
    post("/rooms/7/invites", {}, { response: { id: ASSET } }),
    read(`/users/7/invites/${ASSET}`),
    read(`/rooms/8/invites/${ASSET}`)
  );

  assert.deepEqual(
    linksOf(file, "post", "/rooms/{roomId}/invites").map(([, given]) => given),
    [
      { "path.inviteId": "$response.body#/id" },
      { "path.inviteId": "$response.body#/id" },
    ]
  );
});

test("a value fills the query and a header of a later call", () => {
  const { file } = draft(
    read("/csrf", { response: { csrfToken: TOKEN, next: ASSET } }),
    read(`/rooms?cursor=${ASSET}`, { headers: { "X-CSRF-Token": TOKEN } })
  );

  assert.deepEqual(linksOf(file, "get", "/csrf"), [
    [
      "getRooms",
      {
        "header.X-CSRF-Token": "$response.body#/csrfToken",
        "query.cursor": "$response.body#/next",
      },
    ],
  ]);
});

test("a link from a list takes the first item, because the place in the list is a matter of the recording", () => {
  const { file } = draft(
    read("/rooms", { response: [{ id: ASSET }, { id: ROOM }] }),
    read(`/rooms/${ROOM}`)
  );

  assert.deepEqual(linksOf(file, "get", "/rooms"), [
    ["getRoomsByRoomId", { "path.roomId": "$response.body#/0/id" }],
  ]);
});

test("an answer that is nothing but the id fills with the whole of it", () => {
  const { file } = draft(
    post("/rooms", {}, { text: JSON.stringify(ROOM) }),
    read(`/rooms/${ROOM}`)
  );

  assert.deepEqual(linksOf(file, "post", "/rooms"), [
    ["getRoomsByRoomId", { "path.roomId": "$response.body" }],
  ]);
});

test("a link stands under the status whose answer gave the value", () => {
  const { file } = draft(
    post("/rooms", {}, { status: 200, response: {} }),
    post("/rooms", {}, { status: 201, response: { id: ROOM } }),
    read(`/rooms/${ROOM}`)
  );

  assert.deepEqual(linksOf(file, "post", "/rooms", 200), []);
  assert.equal(linksOf(file, "post", "/rooms", 201).length, 1);
});

test("a link that a person has unticked is none, and proves nothing", () => {
  const entries = inOrder(
    read("/first", { response: { id: "quarterly-report-2026" } }),
    read("/reports?name=quarterly-report-2026")
  );
  const [link] = chainOf(recordingOf(entries)).links;
  assert.ok(link);

  const { file } = draftOf([entries], { untickedLinks: [link.key] });

  assert.deepEqual(linksOf(file, "get", "/first"), []);
  assert.equal(linksOf(draftOf([entries]).file, "get", "/first").length, 1);
});

test("links follow the calls of one recording and never cross into another one", () => {
  const make = inOrder(post("/rooms", {}, { response: { id: ROOM } }));
  const use = inOrder(read(`/rooms/${ROOM}`));

  assert.deepEqual(linksOf(draftOf([make, use]).file, "post", "/rooms"), []);
});

// The schema of the list was once worked out again for each link from it, which took minutes.
test("a long recording with hundreds of links from one list is described in seconds", () => {
  const items = Array.from({ length: 200 }, (_, index) => ({
    id: `${ROOM.slice(0, -3)}${100 + index}`,
    seats: { table: index, rows: [index] },
  }));
  const entries = Array.from({ length: 500 }, (_, index) => [
    read("/rooms", { response: items }),
    read(`/rooms/${items[index % 200]?.id}`),
  ]).flat();
  const started = performance.now();

  const { file } = draft(...entries);

  assert.equal(linksOf(file, "get", "/rooms").length, 1);
  assert.ok(performance.now() - started < 15_000);
});

// What OpenAPI has no words for. A link can fill a whole body, and no field of one.
test("an id in a field of a JSON body or a form is told and not written", () => {
  const { file, notes } = draft(
    post("/assets", {}, { response: { id: ASSET } }),
    post(`/rooms`, { more: { assetIds: [ASSET] } }),
    post("/forms", `asset=${ASSET}`, { type: FORM })
  );

  assert.deepEqual(linksOf(file, "post", "/assets"), []);
  assert.deepEqual(notes, [
    "POST /forms: the value of its form field asset comes from the answer of POST /assets. OpenAPI has no link for that.",
    "POST /rooms: the value of its body field more.assetIds[] comes from the answer of POST /assets. OpenAPI has no link for that.",
  ]);
});

test("a field under a name that is an id is told without the name", () => {
  const { notes, text } = draft(
    post("/assets", {}, { response: { id: ASSET } }),
    post("/rooms", { [ROOM]: { asset: ASSET } })
  );

  assert.deepEqual(notes, [
    "POST /rooms: the value of a field in its body comes from the answer of POST /assets. OpenAPI has no link for that.",
  ]);
  assert.ok(!text.includes(ROOM));
});

test("an id that stands under another id in an answer is told, because the pointer would have that one in it", () => {
  const { file, notes, text } = draft(
    read("/first", { response: { byId: { [ROOM]: { asset: ASSET } } } }),
    read(`/assets/${ASSET}`)
  );

  assert.deepEqual(linksOf(file, "get", "/first"), []);
  assert.deepEqual(notes, [
    "GET /assets/{assetId}: {assetId} comes from the answer of GET /first, from a place that the file cannot name.",
  ]);
  assert.ok(!text.includes(ROOM));
});

test("an id that the first item of a list does not have is told", () => {
  const { file, notes } = draft(
    read("/first", { response: [{ type: "ad" }, { id: ASSET }] }),
    read(`/assets/${ASSET}`)
  );

  assert.deepEqual(linksOf(file, "get", "/first"), []);
  assert.equal(notes.length, 1);
});

test("the links of the demo site lead from the answer that made a record to the calls that use it", () => {
  const { file } = draftOf([loadShareEntries()]);
  const targets = linksOf(file, "post", "/api/rooms", 201);

  assert.ok(targets.length > 0);
  for (const [, parameters] of targets) {
    assert.deepEqual(parameters, { "path.roomId": "$response.body#/data/id" });
  }
});

// ---------- sign-in ----------

const SESSION = { Cookie: "theme=dark; sid=marker-session-1a2b3c" };
const BEARER = { Authorization: `Bearer ${jwt({ sub: "1" })}` };

for (const [scheme, token] of [
  ["Basic", "YWE6YmI="],
  ["bearer", "markerwithoutdigits"],
  ["Bearer", "marker7"],
]) {
  test(`"${scheme} ${token}" is named as that kind of sign-in, whatever its token looks like`, () => {
    const { file } = draft(
      read("/me", { headers: { Authorization: `${scheme} ${token}` } })
    );
    const name = String(scheme).toLowerCase();

    assert.deepEqual(get(file, "components", "securitySchemes"), {
      [name]: { type: "http", scheme: name },
    });
  });
}

test("the kinds of sign-in are named without a value: a cookie, a bearer token, a password and a key in a header", () => {
  const { file, text } = draft(
    read("/a", { headers: SESSION }),
    read("/b", { headers: BEARER }),
    read("/c", { headers: { authorization: "Basic bWFya2VyOm1hcmtlcg==" } }),
    read("/d", { headers: { "X-Api-Key": "marker-key-1a2b3c4d" } }),
    read("/e", { headers: { Authorization: "Token marker-key-1a2b3c4d" } })
  );

  assert.deepEqual(get(file, "components", "securitySchemes"), {
    Authorization: { type: "apiKey", in: "header", name: "Authorization" },
    "X-Api-Key": { type: "apiKey", in: "header", name: "X-Api-Key" },
    basic: { type: "http", scheme: "basic" },
    bearer: { type: "http", scheme: "bearer" },
    "cookie-sid": { type: "apiKey", in: "cookie", name: "sid" },
  });
  assert.ok(!text.includes("marker"));
  assert.ok(!text.includes("theme"));
  assert.ok(!text.includes("eyJ"));
});

test("a call that was only seen with a sign-in claims neither that it needs it nor that it is open, and says so", () => {
  const { file } = draft(read("/me", { headers: SESSION }));

  assert.equal(inCall(file, "get", "/me", "security"), undefined);
  assert.equal(
    inCall(file, "get", "/me", "description"),
    "It was recorded with a sign-in: cookie-sid. No recording shows whether it works without one."
  );
});

test("a call that worked without a sign-in is open, also when it was seen with one too", () => {
  const { file } = draft(
    read("/rooms", { headers: FROM_NETWORK }),
    read("/rooms", { headers: { ...FROM_NETWORK, ...SESSION } })
  );

  assert.deepEqual(inCall(file, "get", "/rooms", "security"), []);
  assert.equal(inCall(file, "get", "/rooms", "description"), undefined);
});

test("a call that was refused with 401 without a sign-in, and worked with one, needs it", () => {
  const { file } = draft(
    read("/me", { status: 401, headers: FROM_NETWORK }),
    read("/me", { headers: { ...FROM_NETWORK, ...BEARER } })
  );

  assert.deepEqual(inCall(file, "get", "/me", "security"), [{ bearer: [] }]);
});

test("a call that worked with two kinds of sign-in does not say which one it needs", () => {
  const { file } = draft(
    read("/me", { status: 401, headers: FROM_NETWORK }),
    read("/me", { headers: { ...FROM_NETWORK, ...BEARER, ...SESSION } })
  );

  assert.equal(inCall(file, "get", "/me", "security"), undefined);
  assert.equal(
    inCall(file, "get", "/me", "description"),
    "It was recorded with a sign-in: bearer, cookie-sid. Without one it was refused."
  );
});

// Without one of these nobody knows whether there was a sign-in: Chrome takes the cookies out of a HAR that it exports, and records some
// requests without what the network added.
for (const [what, headers, others] of [
  ["the file has no cookie and no token anywhere", FROM_NETWORK, {}],
  ["the headers of the network are missing", {}, SESSION],
  ["a header can be a key", { ...FROM_NETWORK, "X-Signature": "a" }, SESSION],
  ["a proof was signed for it", { ...FROM_NETWORK, DPoP: "a.b.c" }, SESSION],
] as const) {
  test(`nothing is claimed of a call without a sign-in when ${what}`, () => {
    const { file } = draft(
      read("/rooms", { headers }),
      read("/me", { headers: others })
    );

    assert.equal(inCall(file, "get", "/rooms", "security"), undefined);
  });
}

test("a call with a key in its address is not open", () => {
  const { file } = draft(
    read("/rooms?api_key=marker", { headers: FROM_NETWORK }),
    read("/me", { headers: SESSION })
  );

  assert.equal(inCall(file, "get", "/rooms", "security"), undefined);
});

test("cookies that say nothing about a sign-in, or have an id as their name, are not named", () => {
  const { file, text } = draft(
    read("/rooms", {
      headers: { Cookie: "theme=a; csrftoken=b; login_1a2b3c4d5e6f7a8b=c" },
    })
  );

  assert.equal(get(file, "components"), undefined);
  assert.match(
    String(inCall(file, "get", "/rooms", "description")),
    /with cookies/u
  );
  assert.ok(!text.includes("1a2b3c"));
});

test("a CSRF token is a header of the call and no sign-in", () => {
  const { file } = draft(
    read("/rooms", { headers: { "X-CSRF-Token": TOKEN } })
  );

  assert.equal(get(file, "components"), undefined);
  assert.equal(
    get(inCall(file, "get", "/rooms", "parameters", 0), "name"),
    "X-CSRF-Token"
  );
});

test("a token that an earlier answer gave to the sign-in is told: a link cannot fill a sign-in", () => {
  const { notes } = draft(
    post("/login", {}, { response: { accessToken: TOKEN } }),
    read("/me", { headers: { Authorization: `Bearer ${TOKEN}` } })
  );

  assert.deepEqual(notes, [
    "GET /me: the value of its header Authorization comes from the answer of POST /login. OpenAPI has no link for that.",
  ]);
});

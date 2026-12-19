// The refusal test with ticked values, on a site in which a name can be used once, whoever uses it.

import assert from "node:assert/strict";
import { test } from "node:test";

import { chainOf } from "../lib/recording.ts";
import { generateRefusalTest } from "../lib/refusal-test.ts";
import type { Entry } from "../lib/types.ts";
import { get, harEntry, itemAt } from "./helpers.ts";
import { runRefusals } from "./mini-site.ts";
import type { SiteAnswer, SiteCall } from "./mini-site.ts";
import { API, BEARER, SIGN_IN, UUID } from "./refusal-recordings.ts";
import { typedOf } from "./unique-shared.ts";

const NAME = "Board room";
const ENV = {
  QADADDY_PASSWORD: "a",
  QADADDY_EMAIL_2: "b@example.com",
  QADADDY_PASSWORD_2: "b",
};
// How the script writes the two endings.
const FIRST = "$".concat("{ENDING}");
const SECOND = "$".concat("{SECOND_ENDING}");
const ENDED = /^Board room (?<ending>qadaddy-[0-9a-f]{6}(?:-2)?)$/u;

const CHAIN: Entry[] = [
  SIGN_IN,
  harEntry({
    method: "POST",
    url: `${API}/rooms`,
    headers: BEARER,
    body: { name: NAME },
    status: 201,
    response: { id: UUID, name: NAME },
    second: 2,
  }),
  harEntry({
    url: `${API}/rooms/${UUID}/seats/${encodeURIComponent(NAME)}`,
    headers: BEARER,
    response: { id: UUID, name: NAME },
    second: 3,
  }),
];
const textOf = (uniqueValues: string[]): string => {
  const { steps, activeLinks } = chainOf({
    entries: CHAIN,
    origins: [],
    untickedLinks: [],
  });
  return generateRefusalTest(steps, activeLinks, {
    typed: typedOf(CHAIN, [], uniqueValues),
  }).text;
};

const reply = (status: number, body: unknown = {}): SiteAnswer => ({
  status,
  body: JSON.stringify(body),
});
/** A site with two users. It takes a name once, and finds a room by its id and its name together. */
const site = () => {
  const rooms: { id: string; name: string; owner: string }[] = [];
  const answerTo = (call: SiteCall): SiteAnswer => {
    const { pathname } = new URL(call.url);
    if (pathname === "/login") {
      return reply(200, {
        accessToken: `token-for-${get(call.data, "password")}-0000000001`,
      });
    }
    const owner = /token-for-(?<user>\w)/u.exec(
      call.headers.Authorization ?? ""
    )?.[1];
    if (owner === undefined) {
      return reply(401);
    }
    if (call.method === "POST") {
      const name = String(get(call.data, "name"));
      if (rooms.some((room) => room.name === name)) {
        return reply(409);
      }
      const id = `33333333-3333-4333-8333-${String(rooms.length).padStart(12, "0")}`;
      rooms.push({ id, name, owner });
      return reply(201, { id, name });
    }
    const parts = pathname.split("/");
    const room = rooms.find(
      (one) =>
        one.id === parts[2] && one.name === decodeURIComponent(itemAt(parts, 4))
    );
    if (room === undefined) {
      // not the 404 of a refusal, so that a call with a wrong name is seen
      return reply(410);
    }
    return room.owner === owner ? reply(200, room) : reply(404);
  };
  return { answerTo, rooms };
};

test("refusals: nothing ticked gives the same text as before", () => {
  assert.equal(textOf([]), textOf(["nowhere"]));
  assert.ok(!textOf([]).includes("ENDING"));
});

test("refusals: the two users make records with two names, each reads its own, and the second one asks for that of the first", async () => {
  const { answerTo, rooms } = site();
  const { problems } = await runRefusals(
    textOf([NAME]),
    { answerTo },
    { env: ENV }
  );

  assert.deepEqual(problems, []);
  const ends = rooms.map(({ name }) => ENDED.exec(name)?.[1]);
  assert.equal(ends.length, 2);
  assert.equal(ends[1], `${itemAt(ends, 0)}-2`);
});

// ---------- a record that is asked for by its id and its name in a body ----------

const ASSET = "22222222-2222-4222-8222-222222222222";
const make = (path: string, body: unknown, id: string, second: number) =>
  harEntry({
    method: "POST",
    url: `${API}${path}`,
    headers: BEARER,
    body,
    ...(typeof body === "string"
      ? { type: "application/x-www-form-urlencoded" }
      : {}),
    status: 201,
    response: { id },
    second,
  });
const look = (body: unknown, second: number): Entry =>
  harEntry({
    method: "POST",
    url: `${API}/lookup`,
    headers: BEARER,
    body,
    response: { ok: true },
    second,
  });
const idOf = (body: unknown, field: string): string =>
  String(get(body, field)).slice(0, 1);
const nameOf = (body: unknown, field: string): string =>
  String(get(body, field)).endsWith("-2") ? "b" : "a";
/** Whose id and whose name the second user sends to /lookup, when every call is allowed: those of "a", the first user, or of "b". */
const lookups = async (entries: Entry[], uniqueValues: string[]) => {
  const { steps, activeLinks } = chainOf({
    entries,
    origins: [],
    untickedLinks: [],
  });
  const { text } = generateRefusalTest(steps, activeLinks, {
    typed: typedOf(entries, [], uniqueValues),
  });
  const bodies: unknown[] = [];
  let count = 0;
  await runRefusals(
    text,
    {
      answerTo: (call) => {
        const { pathname } = new URL(call.url);
        const token = /token-for-(?<user>\w)/u.exec(
          call.headers.Authorization ?? ""
        )?.[1];
        if (pathname === "/login") {
          return reply(200, {
            accessToken: `token-for-${get(call.data, "password")}-0000000001`,
          });
        }
        if (token === undefined) {
          return reply(401);
        }
        if (pathname === "/lookup") {
          if (token === "b") {
            bodies.push(call.data);
          }
          return reply(200, { ok: true });
        }
        count += 1;
        return reply(201, {
          id: `${token.repeat(8)}-3333-4333-8333-${String(count).padStart(12, "0")}`,
        });
      },
    },
    { env: ENV }
  );
  return bodies.map((body) => ({
    room: idOf(body, "roomId"),
    asset: idOf(body, "assetId"),
    name: nameOf(body, "name"),
    assetName: nameOf(body, "assetName"),
  }));
};

test("refusals: the id of the first user goes with the name of the first user, also in a body", async () => {
  const sent = await lookups(
    [
      SIGN_IN,
      make("/rooms", { name: NAME }, UUID, 2),
      look({ roomId: UUID, name: NAME }, 3),
    ],
    [NAME]
  );

  assert.equal(new Set(sent.map(({ room }) => room)).size, 2);
  for (const { room, name } of sent) {
    assert.equal(name, room);
  }
});

test("refusals: with two named records in one call each name goes with its own id", async () => {
  const asset = "Projector";
  const sent = await lookups(
    [
      SIGN_IN,
      make("/rooms", { name: NAME }, UUID, 2),
      make("/assets", { name: asset, room: NAME }, ASSET, 3),
      look({ roomId: UUID, assetId: ASSET, name: NAME, assetName: asset }, 4),
      look({ roomId: UUID, assetId: ASSET, name: NAME, assetName: asset }, 5),
    ],
    [NAME, asset]
  );

  // both are the first user's, only one of them, and none
  assert.equal(new Set(sent.map((one) => one.room + one.asset)).size, 4);
  for (const one of sent) {
    assert.equal(one.assetName, one.asset);
    // the asset was made with the name of its room too, but the name is the room's
    assert.equal(one.name, one.room);
  }
  assert.ok(sent.some(({ room, asset: of }) => room !== of));
});

test("refusals: a name that a record got later goes with that record", async () => {
  const later = "Meeting room";
  const rename = harEntry({
    method: "PUT",
    url: `${API}/rooms/${UUID}`,
    headers: BEARER,
    body: { name: later, asset: ASSET },
    response: { ok: true },
    second: 4,
  });
  const sent = await lookups(
    [
      SIGN_IN,
      make("/rooms", { name: NAME }, UUID, 2),
      make("/assets", { size: 4 }, ASSET, 3),
      rename,
      look({ roomId: UUID, assetId: ASSET, name: later }, 5),
    ],
    [NAME, later]
  );

  assert.ok(sent.some(({ room, asset }) => room !== asset));
  for (const { room, name } of sent) {
    assert.equal(name, room);
  }
});

test("refusals: what the second user makes in a room of the first has a name of its own", () => {
  const asset = "Projector";
  const entries = [
    SIGN_IN,
    make("/rooms", { name: NAME }, UUID, 2),
    make(`/rooms/${UUID}/assets`, { name: asset, room: NAME }, ASSET, 3),
    harEntry({
      url: `${API}/rooms/${UUID}/assets?name=${asset}`,
      headers: BEARER,
      response: [],
      second: 4,
    }),
  ];
  const { steps, activeLinks } = chainOf({
    entries,
    origins: [],
    untickedLinks: [],
  });
  const { text } = generateRefusalTest(steps, activeLinks, {
    typed: typedOf(entries, [], [NAME, asset]),
  });

  assert.ok(
    text.includes(
      `{ name: \`Projector ${SECOND}\`, room: \`Board room ${FIRST}\` }`
    ),
    text
  );
  // looked for in the room of the first user, it is the one that the first user made
  assert.match(
    text,
    /\$\{rooms2\.id\}\/assets\?name=Projector%20\$\{ENDING\}/u
  );
});

for (const [what, body] of [
  ["JSON", { name: NAME }],
  ["a form", "name=Board+room&size=4"],
] as const) {
  test(`refusals: the second user's own room keeps its name, when only the other record is the first user's (made with ${what})`, async () => {
    const sent = await lookups(
      [
        SIGN_IN,
        make("/rooms", body, UUID, 2),
        make("/assets", { size: 4 }, ASSET, 3),
        look({ roomId: UUID, assetId: ASSET, name: NAME }, 4),
      ],
      [NAME]
    );

    assert.ok(sent.length > 2);
    for (const { room, name } of sent) {
      assert.equal(name, room);
    }
  });
}

test("refusals: without the tick the second user cannot make its record, because the name is taken", async () => {
  const { answerTo } = site();
  const { problems } = await runRefusals(
    textOf([]),
    { answerTo },
    { env: ENV }
  );

  assert.ok(problems.length > 0);
});

test("refusals: without a second user there is no second ending", () => {
  const { steps, activeLinks } = chainOf({
    entries: CHAIN.slice(1),
    origins: [],
    untickedLinks: [],
  });
  const { text } = generateRefusalTest(steps, activeLinks, {
    typed: typedOf(CHAIN.slice(1), [], [NAME]),
  });

  assert.match(text, /Board room \$\{ENDING\}/u);
  assert.doesNotMatch(text, /SECOND_ENDING/u);
});

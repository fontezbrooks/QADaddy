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

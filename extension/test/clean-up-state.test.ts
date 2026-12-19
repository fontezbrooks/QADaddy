// What the answer to a DELETE can hand to a later step: a cookie or a token. Such a DELETE cannot run after that step.

import assert from "node:assert/strict";
import { test } from "node:test";

import { cleanUps, fromHar, usedCleanUps } from "../lib/recording.ts";
import type { Entry } from "../lib/types.ts";
import { recordingOf, save } from "./action-events.ts";
import { ASSET, NOTE, ROOM, SECOND_TOKEN, TOKEN } from "./clean-up-shared.ts";
import { harEntry } from "./helpers.ts";
import type { EntryMore } from "./helpers.ts";
import { call } from "./unique-shared.ts";

const OLD_COOKIE = { Cookie: "sid=marker-1" };
const NEW_COOKIE = { Cookie: "theme=dark; sid=marker-2" };
const sets = (cookie: string) => ({
  responseHeaders: { "Set-Cookie": `${cookie}; Path=/` },
});
const asOld = { headers: { "X-CSRF-Token": TOKEN } };
const asNew = { headers: { "X-CSRF-Token": SECOND_TOKEN } };

const session = call(1, "GET", "/session", sets("sid=marker-1"));
const makesRoom = (more: EntryMore = {}): Entry =>
  call(2, "POST", "/rooms", {
    body: { name: "Board room" },
    status: 201,
    response: { data: { id: ROOM } },
    ...more,
  });
const deletesRoom = (more: EntryMore = {}): Entry =>
  call(5, "DELETE", `/rooms/${ROOM}`, more);

/** A read at another host. */
const readAt = (host: string, more: EntryMore = {}): Entry =>
  harEntry({ url: `https://${host}/profile`, second: 7, ...more });

/** For each DELETE why it cannot be used, or null. */
const reasonsOf = (entries: Entry[], cleanUp: string[] = []) =>
  cleanUps(recordingOf(entries, { cleanUp })).map(({ reason }) => reason);

const SENDS_COOKIE = "step 4 sends a cookie that its answer set";
const SENDS_TOKEN = "step 4 sends a new token, perhaps one from its answer";
const SENDS_VALUE = "step 4 sends a value from its answer";
const handed: [title: string, entries: Entry[], reason: string][] = [
  [
    "a new cookie",
    [
      session,
      makesRoom({ headers: OLD_COOKIE }),
      deletesRoom({ headers: OLD_COOKIE, ...sets("undo=marker-3") }),
      call(7, "GET", "/undo", {
        headers: { Cookie: "sid=marker-1; undo=marker-3" },
      }),
    ],
    SENDS_COOKIE,
  ],
  [
    "a cookie in the place of an older one",
    [
      session,
      makesRoom({ headers: OLD_COOKIE }),
      deletesRoom({ headers: OLD_COOKIE, ...sets("sid=marker-2") }),
      call(7, "GET", "/profile", { headers: NEW_COOKIE }),
    ],
    SENDS_COOKIE,
  ],
  [
    "a cookie in the place of an older one, at another host of the same site",
    [
      session,
      makesRoom({ headers: OLD_COOKIE }),
      deletesRoom({ headers: OLD_COOKIE, ...sets("sid=marker-2") }),
      readAt("accounts.api.test", { headers: NEW_COOKIE }),
    ],
    SENDS_COOKIE,
  ],
  [
    "a cookie that it took away",
    [
      call(1, "GET", "/session", sets("draft=marker-1")),
      makesRoom({ headers: { Cookie: "draft=marker-1" } }),
      deletesRoom({
        headers: { Cookie: "draft=marker-1" },
        ...sets("draft=; Max-Age=0"),
      }),
      call(7, "GET", "/profile"),
    ],
    "its answer takes a cookie away, and step 4 comes after it",
  ],
  [
    "a token in its body, sent in a header",
    [
      call(1, "GET", "/csrf", { response: { csrfToken: TOKEN } }),
      makesRoom(asOld),
      deletesRoom({ ...asOld, response: { csrfToken: SECOND_TOKEN } }),
      call(7, "POST", "/log", { body: {}, ...asNew }),
    ],
    SENDS_VALUE,
  ],
  [
    "a token in its body, sent in a body",
    [
      call(1, "GET", "/csrf", { response: { csrfToken: TOKEN } }),
      makesRoom(asOld),
      deletesRoom({ ...asOld, response: { csrfToken: SECOND_TOKEN } }),
      call(7, "POST", "/log", { body: { csrfToken: SECOND_TOKEN } }),
    ],
    SENDS_VALUE,
  ],
  [
    "a token in a body that is not JSON",
    [
      call(1, "GET", "/csrf", { response: { csrfToken: TOKEN } }),
      makesRoom(asOld),
      deletesRoom({ ...asOld, response: `<meta content="${SECOND_TOKEN}">` }),
      call(7, "POST", "/log", { body: {}, ...asNew }),
    ],
    SENDS_TOKEN,
  ],
  [
    "a token in a header",
    [
      call(1, "GET", "/csrf", { response: { csrfToken: TOKEN } }),
      makesRoom(asOld),
      deletesRoom({
        ...asOld,
        responseHeaders: { "X-CSRF-Token": SECOND_TOKEN },
      }),
      call(7, "POST", "/log", { body: {}, ...asNew }),
    ],
    SENDS_TOKEN,
  ],
  [
    "a bearer token in a header",
    [
      call(1, "GET", "/start"),
      makesRoom({ headers: { Authorization: `Bearer ${TOKEN}` } }),
      deletesRoom({
        headers: { Authorization: `Bearer ${TOKEN}` },
        responseHeaders: { Authorization: `Bearer ${SECOND_TOKEN}` },
      }),
      call(7, "GET", "/profile", {
        headers: { Authorization: `Bearer ${SECOND_TOKEN}` },
      }),
    ],
    SENDS_TOKEN,
  ],
];
for (const [title, entries, reason] of handed) {
  test(`a later step needs ${title}: the DELETE cannot be used, and a mark in a file has no effect`, () => {
    assert.deepEqual(reasonsOf(entries), [reason]);

    const marked = recordingOf(entries, { cleanUp: ["2:DELETE"] });
    assert.deepEqual(usedCleanUps(marked), []);
    // The file holds no header of an answer but Set-Cookie, and no secret when they are taken out.
    for (const redact of [true, false]) {
      const opened = fromHar(save(marked, { redact }).text);
      assert.deepEqual(opened.cleanUp, ["2:DELETE"]);
      assert.deepEqual(usedCleanUps(opened), []);
    }
  });

  test(`no later step needs ${title}: the DELETE can be used`, () => {
    assert.deepEqual(reasonsOf(entries.slice(0, 3)), [null]);
  });
}

test("the link of a token is unticked: the site still gave the token with the DELETE, so it cannot be used", () => {
  const [, entries = []] =
    handed.find(([title]) => title === "a token in its body, sent in a body") ??
    [];
  const recording = recordingOf(entries, {
    untickedLinks: ['3:body:["csrfToken"]'],
  });
  assert.deepEqual(
    cleanUps(recording).map(({ reason }) => reason),
    [SENDS_TOKEN]
  );
});

// ---------- what is no reason ----------

const harmless: [title: string, entries: Entry[]][] = [
  [
    "a new cookie that no later step sends",
    [
      session,
      makesRoom({ headers: OLD_COOKIE }),
      deletesRoom({ headers: OLD_COOKIE, ...sets("flash=deleted") }),
      call(7, "GET", "/profile", { headers: OLD_COOKIE }),
    ],
  ],
  [
    "another site has a cookie with the same name",
    [
      session,
      makesRoom({ headers: OLD_COOKIE }),
      deletesRoom({ headers: OLD_COOKIE, ...sets("sid=marker-2") }),
      readAt("unrelated.test", { headers: { Cookie: "sid=marker-9" } }),
    ],
  ],
  [
    "it goes to another site, which never had the cookie that was taken away",
    [
      session,
      makesRoom({ headers: OLD_COOKIE }),
      deletesRoom({ headers: OLD_COOKIE, ...sets("draft=; Max-Age=0") }),
      readAt("unrelated.test"),
    ],
  ],
  [
    "the token that was sent before",
    [
      makesRoom(asOld),
      deletesRoom(asOld),
      call(7, "POST", "/log", { body: {}, ...asOld }),
    ],
  ],
  [
    "a token that an answer before the DELETE gave",
    [
      call(1, "GET", "/csrf", { response: { csrfToken: SECOND_TOKEN } }),
      makesRoom(),
      deletesRoom({ response: { csrfToken: SECOND_TOKEN } }),
      call(7, "POST", "/log", { body: {}, ...asNew }),
    ],
  ],
  [
    "a token that another answer after the DELETE gave",
    [
      makesRoom(asOld),
      deletesRoom(asOld),
      call(6, "GET", "/csrf", { response: { csrfToken: SECOND_TOKEN } }),
      call(7, "POST", "/log", { body: {}, ...asNew }),
    ],
  ],
];
for (const [title, entries] of harmless) {
  test(`a later step after the DELETE is no reason against it: ${title}`, () => {
    assert.deepEqual(reasonsOf(entries), [null]);
  });
}

// ---------- a site that renews with every answer ----------

/** Each call sends the cookie and the token of the answer before it. */
const renewed = (
  second: number,
  method: string,
  path: string,
  more: EntryMore = {}
): Entry =>
  call(second, method, path, {
    headers: {
      Cookie: `sid=marker-${second - 1}`,
      "X-CSRF-Token": `marker-token-${second - 1}`,
    },
    ...more,
    response: { id: more.response, csrfToken: `marker-token-${second}` },
    ...sets(`sid=marker-${second}`),
  });
const makes = (second: number, path: string, response: string): Entry =>
  renewed(second, "POST", path, { body: {}, status: 201, response });
const RENEWING = [
  makes(1, "/rooms", ROOM),
  makes(2, "/assets", ASSET),
  makes(3, "/notes", NOTE),
  renewed(4, "DELETE", `/notes/${NOTE}`),
  renewed(5, "DELETE", `/assets/${ASSET}`),
  renewed(6, "DELETE", `/rooms/${ROOM}`),
];

const first = (number: number): string =>
  `step ${number} sends a value from its answer. Use that one as clean-up first`;
test("on a site that renews its cookie and its token with every answer, the DELETE calls at the end can be marked from the last one on", () => {
  assert.deepEqual(reasonsOf(RENEWING), [first(5), first(6), null]);
  assert.deepEqual(reasonsOf(RENEWING, ["5:DELETE"]), [first(5), null, null]);
  assert.deepEqual(
    usedCleanUps(
      recordingOf(RENEWING, { cleanUp: ["3:DELETE", "4:DELETE", "5:DELETE"] })
    ),
    [3, 4, 5]
  );
});
test("there a step after the DELETE calls that is no clean-up stops all of them, and no other mark is asked for", () => {
  const entries = [...RENEWING, renewed(7, "GET", "/profile")];
  assert.deepEqual(
    reasonsOf(entries, ["3:DELETE", "4:DELETE", "5:DELETE"]).at(-1),
    "step 7 sends a value from its answer"
  );
  assert.deepEqual(
    usedCleanUps(
      recordingOf(entries, { cleanUp: ["3:DELETE", "4:DELETE", "5:DELETE"] })
    ),
    []
  );
});

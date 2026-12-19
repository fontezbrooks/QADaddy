// The three scripts with calls that run as clean-up, against a local site that counts its records. The bash and the TypeScript script
// are started as a person starts them, and the Playwright test runs on the stand-in for Playwright.

import assert from "node:assert/strict";
import { once } from "node:events";
import { afterEach, test } from "node:test";
import { setTimeout } from "node:timers/promises";

import type { Entry } from "../lib/types.ts";
import {
  cleaningScript,
  played,
  run,
  skipOf,
  stopSites,
} from "./clean-up-run.ts";
import type { Ran } from "./clean-up-run.ts";
import {
  ASSET,
  CHAIN,
  NOTE,
  OLD,
  ROOM,
  SECOND_TOKEN,
  TOKEN,
} from "./clean-up-shared.ts";
import { makeSite } from "./clean-up-site.ts";
import { harEntry, itemAt, messageOf } from "./helpers.ts";
import { LANGUAGES, call } from "./unique-shared.ts";

afterEach(stopSites);

const STARTED_WITH = [`/rooms/${OLD}`];
const GUID = "[0-9a-f-]{36}";
const CREATED = "201 Created";

const deletesOf = ({ calls }: Ran): string[] =>
  calls.filter((sent) => sent.startsWith("DELETE"));
/** The ids in the answers to the POST calls are in the paths of the records that are left or deleted, so a run is told by these. */
const assertNoRecordedId = ({ calls }: Ran): void => {
  for (const sent of calls) {
    assert.doesNotMatch(sent, new RegExp(`${ROOM}|${ASSET}|${NOTE}`, "u"));
  }
};
const makesRoom = itemAt(CHAIN, 1);
const deletesRoom = itemAt(CHAIN, 5);

/** A page takes a new token before each write. The site refuses the one before. */
const WITH_TOKEN: Entry[] = [
  call(1, "GET", "/csrf", {
    response: { data: { csrfToken: TOKEN } },
    responseHeaders: { "Set-Cookie": "sid=marker-1; Path=/; HttpOnly" },
  }),
  call(2, "POST", "/rooms", {
    headers: { "X-CSRF-Token": TOKEN, Cookie: "sid=marker-1" },
    body: { name: "Board room" },
    status: 201,
    response: { data: { id: ROOM } },
  }),
  call(3, "GET", "/csrf", {
    headers: { Cookie: "sid=marker-1" },
    response: { data: { csrfToken: SECOND_TOKEN } },
    responseHeaders: { "Set-Cookie": "sid=marker-2; Path=/; HttpOnly" },
  }),
  call(4, "GET", `/rooms/${ROOM}`, {
    headers: { Cookie: "sid=marker-2" },
    response: { data: { id: ROOM } },
  }),
  call(5, "DELETE", `/rooms/${ROOM}`, {
    headers: { "X-CSRF-Token": SECOND_TOKEN, Cookie: "sid=marker-2" },
    response: { data: { id: ROOM } },
  }),
];

/** The chain on a site that sets a new cookie with every answer. */
const NEW_COOKIES: Entry[] = CHAIN.map((entry, index) => ({
  ...entry,
  request: {
    ...entry.request,
    headers: [
      ...(entry.request.headers ?? []),
      ...(index === 0
        ? []
        : [{ name: "Cookie", value: `sid=marker-${index}` }]),
    ],
  },
  response: {
    ...entry.response,
    headers: [{ name: "Set-Cookie", value: `sid=marker-${index + 1}; Path=/` }],
  },
}));

const makes = (id: string) => ({ body: {}, status: 201, response: { id } });
const other = (second: number, method: string, path: string, more = {}) =>
  harEntry({
    method,
    url: `https://other.example.com${path}`,
    second,
    ...more,
  });
/** A note is made in a room that was there before. */
const BELOW_OLD: Entry[] = [
  itemAt(CHAIN, 0),
  call(2, "POST", `/rooms/${OLD}/notes`, {
    body: { text: "x" },
    status: 201,
    response: { data: { id: NOTE } },
  }),
  call(3, "DELETE", `/rooms/${OLD}/notes/${NOTE}`),
];

const tokenOf = (number: number): string => `marker-token-${number}23456`;
/** A write that sends the token of the answer before it, and gets a new one. */
const renewing = (
  second: number,
  method: string,
  path: string,
  id: string
): Entry =>
  call(second, method, path, {
    headers: { "X-CSRF-Token": tokenOf(second - 1) },
    ...(method === "POST" ? { body: { name: "Clock" }, status: 201 } : {}),
    response: { data: { id }, csrfToken: tokenOf(second) },
  });
const NEW_TOKENS: Entry[] = [
  call(1, "GET", "/csrf", {
    response: { data: { csrfToken: tokenOf(1) } },
  }),
  renewing(2, "POST", "/rooms", ROOM),
  renewing(3, "POST", "/assets", ASSET),
  renewing(4, "POST", "/notes", NOTE),
  renewing(5, "DELETE", `/notes/${NOTE}`, NOTE),
  renewing(6, "DELETE", `/assets/${ASSET}`, ASSET),
  renewing(7, "DELETE", `/rooms/${ROOM}`, ROOM),
];

const signIn = (second: number, token: string): Entry =>
  call(second, "POST", "/login", {
    body: { code: `marker-${second}` },
    response: { data: { id: token } },
    status: 201,
  });
const as = (token: string) => ({
  headers: { Authorization: `Bearer ${token}` },
});

const TEAM = "44444444-4444-4444-8444-444444444444";
/** The calls that delete send ids of the run also beside their address. */
const WITH_MORE: Entry[] = [
  call(1, "POST", "/teams", {
    body: { name: "Team" },
    status: 201,
    response: { data: { id: TEAM } },
  }),
  call(2, "POST", "/rooms", {
    headers: { "X-Team": TEAM },
    body: { name: "Board room" },
    status: 201,
    response: { data: { id: ROOM } },
  }),
  call(3, "POST", `/rooms/${ROOM}/notes`, {
    body: { text: "x" },
    status: 201,
    response: { data: { id: NOTE } },
  }),
  call(4, "DELETE", `/rooms/${ROOM}/notes/${NOTE}?roomId=${ROOM}&force=true`, {
    body: { noteId: NOTE, roomId: ROOM },
  }),
  call(5, "DELETE", `/rooms/${ROOM}`, {
    headers: { "X-Team": TEAM },
    body: `roomId=${ROOM}`,
    type: "application/x-www-form-urlencoded",
  }),
  call(6, "DELETE", `/teams/${TEAM}`),
];

for (const language of LANGUAGES) {
  const skip = skipOf(language);

  test(`${language}: a script without a mark is the same as before`, () => {
    const before = cleaningScript(language, CHAIN, undefined);
    assert.equal(cleaningScript(language, CHAIN, []), before);
    assert.doesNotMatch(before, /clean-?up|KEPT_|kept\[|HEAD_FILE/iu);
  });

  test(
    `${language}: the marked calls run after the chain, in the recorded order, with the ids of this run`,
    { skip },
    async () => {
      const entries = [
        ...CHAIN,
        call(7, "GET", "/rooms", { response: { data: [] } }),
      ];
      const ran = await run(language, entries, [5, 6]);

      assert.ok(ran.isPassed, ran.said);
      assert.deepEqual(ran.left, STARTED_WITH);
      assertNoRecordedId(ran);
      assert.equal(ran.calls.length, 7);
      assert.equal(ran.calls.at(-3), "GET /rooms");
      assert.match(itemAt(ran.calls, 5), /^DELETE \/assets\//u);
      assert.match(itemAt(ran.calls, 6), /^DELETE \/rooms\//u);
      assert.doesNotMatch(ran.said, /Not deleted/u);
    }
  );

  test(
    `${language}: an older record with the same name stays`,
    { skip },
    async () => {
      const ran = await run(language, [makesRoom, deletesRoom], [2]);
      assert.ok(ran.isPassed, ran.said);
      assert.deepEqual(ran.left, STARTED_WITH);
    }
  );

  test(
    `${language}: the clean-up runs also when a step in the middle fails, and that failure stays the one that is told`,
    { skip },
    async () => {
      const ran = await run(language, CHAIN, [5, 6], {
        refuse: { "GET /rooms/": 500 },
      });

      assert.ok(!ran.isPassed);
      assert.equal(deletesOf(ran).length, 2);
      assert.deepEqual(ran.left, STARTED_WITH);
      assert.match(ran.failure, /the text of the server/u);
      assert.doesNotMatch(ran.said, /Not deleted/u);
    }
  );

  test(
    `${language}: a call whose record was never made is skipped, and the others run`,
    { skip },
    async () => {
      const second = await run(language, CHAIN, [5, 6], {
        refuse: { "POST /assets": 500 },
      });
      assert.ok(!second.isPassed);
      assert.equal(deletesOf(second).length, 1);
      assert.match(itemAt(deletesOf(second), 0), /^DELETE \/rooms\//u);
      assert.deepEqual(second.left, STARTED_WITH);
      assert.doesNotMatch(second.said, /Not deleted/u);

      const first = await run(language, CHAIN, [5, 6], {
        refuse: { "POST /rooms": 500 },
      });
      assert.ok(!first.isPassed);
      assert.deepEqual(deletesOf(first), []);
      assert.deepEqual(first.left, STARTED_WITH);
    }
  );

  test(
    `${language}: a clean-up call that fails makes the run fail, names its path with the id of this run, and the next one is sent`,
    { skip },
    async () => {
      const ran = await run(language, CHAIN, [5, 6], {
        refuse: { "DELETE /assets/": 500 },
      });

      assert.ok(!ran.isPassed);
      assert.equal(deletesOf(ran).length, 2);
      assert.equal(ran.left.length, 2);
      const path = itemAt(ran.left, 1);
      assert.ok(
        ran.said.includes(`Not deleted: step 5, DELETE ${path}, got 500.`),
        ran.said
      );
      assert.doesNotMatch(ran.said, /the text of the server/u);
      assert.doesNotMatch(
        ran.said,
        new RegExp(`${ASSET}|DELETE /rooms/${GUID}, got`, "u")
      );
    }
  );

  test(
    `${language}: a clean-up call that fails beside a failed step does not hide that one`,
    { skip },
    async () => {
      const ran = await run(language, CHAIN, [5, 6], {
        refuse: { "GET /rooms/": 503, "DELETE /": 500 },
      });

      assert.ok(!ran.isPassed);
      assert.equal(deletesOf(ran).length, 2);
      assert.match(ran.failure, /503/u);
      // runChain() of the TypeScript script throws the failure of the chain, so that one is printed last.
      const inOrder =
        language === "typescript"
          ? /Not deleted: step 5[^\n]*\nNot deleted: step 6[\s\S]*503/u
          : /503[\s\S]*Not deleted: step 5[\s\S]*Not deleted: step 6/u;
      assert.match(ran.said, inOrder);
      assert.equal(ran.left.length, 3);
    }
  );

  test(
    `${language}: nothing is deleted when the site does not say that it made the record`,
    { skip },
    async () => {
      const ran = await run(language, [makesRoom, deletesRoom], [2], {
        created: 200,
      });

      assert.deepEqual(deletesOf(ran), []);
      assert.ok(!ran.isPassed);
      assert.match(ran.said, /Not deleted: step 2, DELETE \/rooms\//u);
      assert.ok(ran.said.includes(CREATED), ran.said);
    }
  );

  for (const id of [
    "",
    ".",
    "..",
    null,
    0,
    12.5,
    1e300,
    true,
    "a\nb",
    ["a"],
    { id: 1 },
  ]) {
    test(
      `${language}: an answer with the id ${JSON.stringify(id)} deletes nothing, and that is told`,
      { skip },
      async () => {
        const ran = await run(language, [makesRoom, deletesRoom], [2], {
          ids: [id],
        });
        assert.deepEqual(deletesOf(ran), []);
        assert.ok(!ran.isPassed);
        assert.match(ran.said, /Not deleted: step 2, DELETE \/rooms\//u);
      }
    );
  }

  for (const id of ["a/../b?c=1#d %41 é'\"$(id)`x`\\", 12_345_678]) {
    test(
      `${language}: the id ${id} is escaped in the address, and only its record goes`,
      { skip },
      async () => {
        const ran = await run(language, [makesRoom, deletesRoom], [2], {
          ids: [id],
        });
        assert.doesNotMatch(ran.said, /Not deleted/u);
        assert.equal(deletesOf(ran).length, 1);
        assert.deepEqual(ran.left, STARTED_WITH);
      }
    );
  }

  test(
    `${language}: the clean-up sends the newest token and cookie that the run got, at whatever step it ends`,
    { skip },
    async () => {
      const rules = { needsToken: true, hasCookies: language !== "playwright" };
      const passed = await run(language, WITH_TOKEN, [5], rules);
      assert.ok(passed.isPassed, passed.said);
      assert.deepEqual(passed.left, STARTED_WITH);

      // Step 3, which gave the recorded DELETE its token, is not reached: the one of step 1 is the newest.
      const entries = [
        ...WITH_TOKEN.slice(0, 2),
        call(2, "GET", "/assets/none"),
        ...WITH_TOKEN.slice(2),
      ];
      const early = await run(language, entries, [6], rules);
      assert.ok(!early.isPassed);
      assert.doesNotMatch(early.calls.join("\n"), /csrf[\s\S]*csrf/u);
      assert.equal(deletesOf(early).length, 1);
      assert.deepEqual(early.left, STARTED_WITH);

      const late = await run(language, WITH_TOKEN, [5], {
        ...rules,
        refuse: { "GET /rooms/": 500 },
      });
      assert.ok(!late.isPassed);
      assert.equal(deletesOf(late).length, 1);
      assert.deepEqual(late.left, STARTED_WITH);
    }
  );

  // The stand-in for Playwright keeps no cookies. The demo tests run the real one on a site that changes its session.
  if (language !== "playwright") {
    test(
      `${language}: several clean-up calls in a row each send the cookie that the answer before them set`,
      { skip },
      async () => {
        const rules = { renewsCookie: true };
        const passed = await run(language, NEW_COOKIES, [5, 6], rules);
        assert.ok(passed.isPassed, passed.said);
        assert.equal(deletesOf(passed).length, 2);
        assert.deepEqual(passed.left, STARTED_WITH);

        const failed = await run(language, NEW_COOKIES, [5, 6], {
          ...rules,
          refuse: { "GET /rooms/": 500 },
        });
        assert.ok(!failed.isPassed);
        assert.equal(deletesOf(failed).length, 2);
        assert.deepEqual(failed.left, STARTED_WITH);
      }
    );
  }

  test(
    `${language}: the token of another address is sent when the chain ends before the recorded one is there`,
    { skip },
    async () => {
      const others = WITH_TOKEN.slice(1);
      const entries = [
        call(1, "GET", "/csrf/first", {
          response: { data: { csrfToken: TOKEN } },
          responseHeaders: { "Set-Cookie": "sid=marker-1; Path=/; HttpOnly" },
        }),
        ...others.slice(0, 1),
        call(2, "GET", "/assets/none"),
        ...others.slice(1),
      ];
      const ran = await run(language, entries, [6], { needsToken: true });
      assert.ok(!ran.isPassed);
      assert.equal(deletesOf(ran).length, 1);
      assert.deepEqual(ran.left, STARTED_WITH, ran.said);
    }
  );

  test(
    `${language}: a token that comes with the answer to a clean-up call is sent by the next one, also when a call between them fails`,
    { skip },
    async () => {
      const rules = { needsToken: true, renewsToken: true };
      const passed = await run(language, NEW_TOKENS, [5, 6, 7], rules);
      assert.ok(passed.isPassed, passed.said);
      assert.equal(deletesOf(passed).length, 3);
      assert.deepEqual(passed.left, STARTED_WITH);

      const refuse = { "DELETE /assets/": 500 };
      const beside = await run(language, NEW_TOKENS, [5, 6, 7], {
        ...rules,
        refuse,
      });
      assert.ok(!beside.isPassed);
      assert.equal(beside.left.length, 2);
      assert.match(itemAt(beside.left, 1), /^\/assets\//u);
    }
  );

  test(
    `${language}: the clean-up is sent as the user who sent the recorded DELETE, also when another one signed in later`,
    { skip },
    async () => {
      const entries = [
        signIn(1, TOKEN),
        signIn(2, SECOND_TOKEN),
        call(3, "POST", "/rooms", {
          ...as(TOKEN),
          body: { name: "Board room" },
          status: 201,
          response: { data: { id: ROOM } },
        }),
        call(4, "DELETE", `/rooms/${ROOM}`, as(TOKEN)),
        call(5, "GET", "/rooms", {
          ...as(SECOND_TOKEN),
          response: { data: [] },
        }),
      ];
      const ran = await run(language, entries, [4]);
      const users = ran.sent.map(
        ({ headers }) => headers.Authorization ?? headers.authorization
      );
      assert.ok(users[2]);
      assert.equal(users[4], users[2]);
      assert.notEqual(users[3], users[2]);
    }
  );

  test(
    `${language}: a new record below an old one is deleted, and only that one`,
    { skip },
    async () => {
      const ran = await run(language, BELOW_OLD, [3]);
      assert.ok(ran.isPassed, ran.said);
      assert.equal(deletesOf(ran).length, 1);
      assert.deepEqual(ran.left, STARTED_WITH);
    }
  );

  test(
    `${language}: an id of an old record that would lead to another address is not sent`,
    { skip },
    async () => {
      const ran = await run(language, BELOW_OLD, [3], { listed: ".." });
      assert.ok(!ran.isPassed);
      assert.deepEqual(deletesOf(ran), []);
      assert.match(ran.said, /Not deleted: step 3, /u);
    }
  );

  test(
    `${language}: the id of another new record can be in the address too`,
    { skip },
    async () => {
      const entries = [
        makesRoom,
        call(3, "POST", `/rooms/${ROOM}/notes`, {
          body: { text: "x" },
          status: 201,
          response: { data: { id: NOTE } },
        }),
        call(5, "DELETE", `/rooms/${ROOM}/notes/${NOTE}`),
        deletesRoom,
      ];
      const ran = await run(language, entries, [3, 4]);
      assert.ok(ran.isPassed, ran.said);
      assert.equal(deletesOf(ran).length, 2);
      assertNoRecordedId(ran);
      assert.deepEqual(ran.left, STARTED_WITH);
    }
  );

  test(
    `${language}: ids of this run that the recorded DELETE also sent in its body, its query and a header are the ones of this run there too`,
    { skip },
    async () => {
      const ran = await run(language, WITH_MORE, [4, 5, 6]);
      assert.ok(ran.isPassed, ran.said);
      assert.deepEqual(ran.left, STARTED_WITH);
      const [note, room] = ran.sent.slice(-3);
      const [, roomId, , noteId] = String(note?.path).split("/").slice(1);
      assert.deepEqual(JSON.parse(String(note?.text)), { noteId, roomId });
      assert.equal(room?.text, `roomId=${roomId}`);
      const teamId = itemAt(ran.calls, 5).split("/").at(-1);
      assert.equal(room?.headers["X-Team"] ?? room?.headers["x-team"], teamId);
    }
  );

  test(
    `${language}: a ticked name in the address of a clean-up call gets the ending too, also in what is told`,
    { skip },
    async () => {
      const entries = [
        call(1, "POST", "/sites", {
          body: { slug: "board-room" },
          status: 201,
        }),
        call(2, "POST", "/sites/board-room/notes", {
          body: { text: "x" },
          status: 201,
          response: { data: { id: NOTE } },
        }),
        call(3, "DELETE", `/sites/board-room/notes/${NOTE}`),
      ];
      const ticked = ["board-room"];
      const ran = await run(language, entries, [3], {}, ticked);
      assert.ok(ran.isPassed, ran.said);
      assert.match(
        itemAt(ran.calls, 2),
        /^DELETE \/sites\/board-room-qadaddy-[0-9a-f]{6}\/notes\//u
      );
      // The site itself, which no marked call deletes, is the only one left.
      assert.equal(ran.left.length, 2);

      const rules = { refuse: { "DELETE /": 500 } };
      const refused = await run(language, entries, [3], rules, ticked);
      const left = refused.left.at(-1);
      assert.ok(
        refused.said.includes(`Not deleted: step 3, DELETE ${left}, got 500.`),
        refused.said
      );
    }
  );

  test(`${language}: the tokens of two sites are kept apart`, () => {
    const csrf = { response: { data: { csrfToken: TOKEN } } };
    const otherCsrf = { response: { data: { csrfToken: SECOND_TOKEN } } };
    const headers = { "X-CSRF-Token": TOKEN };
    const otherHeaders = { "X-CSRF-Token": SECOND_TOKEN };
    const script = cleaningScript(
      language,
      [
        call(1, "GET", "/csrf", csrf),
        other(2, "GET", "/csrf", otherCsrf),
        call(3, "POST", "/rooms", { headers, ...makes(ROOM) }),
        other(4, "POST", "/notes", { headers: otherHeaders, ...makes(NOTE) }),
        other(5, "DELETE", `/notes/${NOTE}`, { headers: otherHeaders }),
        call(6, "DELETE", `/rooms/${ROOM}`, { headers }),
      ],
      [5, 6]
    );
    const name =
      language === "bash"
        ? /\bKEPT_[0-9]\b/gu
        : /(?<=(?:kept|found)\[)"[^"]+"/gu;
    assert.equal(new Set(script.match(name)).size, 4);
  });

  test(
    `${language}: a ticked name gets its ending, and the record is deleted`,
    { skip },
    async () => {
      const ran = await run(language, CHAIN, [5, 6], {}, ["Board room"]);
      assert.ok(ran.isPassed, ran.said);
      assert.match(ran.said, /qadaddy-[0-9a-f]{6}/u);
      assert.deepEqual(ran.left, STARTED_WITH);
    }
  );
}

// ---------- only Playwright ----------

test("playwright: a create that is under way when the time is over is waited for, and no step after it is sent", async () => {
  const site = makeSite();
  const script = cleaningScript("playwright", CHAIN, [5, 6]);
  const events = new EventTarget();
  const over = once(events, "over");
  const { hookError } = await played(script, site, {
    over,
    before: async (path) => {
      if (path === "/assets") {
        events.dispatchEvent(new Event("over"));
        await setTimeout(20);
      }
    },
  });

  assert.equal(hookError, null);
  assert.deepEqual(site.left(), STARTED_WITH);
  assert.doesNotMatch(site.calls.join("\n"), /GET \/rooms\//u);
});

test("playwright: the clean-up gets time of its own, and no limit stays no limit", async () => {
  const script = cleaningScript("playwright", CHAIN, [5, 6]);
  for (const [timeout, wanted] of [
    [5000, 95_000],
    [500_000, 500_000],
    [0, 0],
  ] as const) {
    const { limits, error } = await played(script, makeSite(), { timeout });
    assert.equal(error, null);
    assert.deepEqual(limits, [wanted]);
  }
});

test("playwright: each clean-up call is a step of its own, with its recorded number", async () => {
  const { titles, hookError } = await played(
    cleaningScript("playwright", CHAIN, [5, 6]),
    makeSite({ refuse: { "DELETE /assets/": 500 } })
  );
  assert.deepEqual(
    titles.map((title) => title.slice(0, 9)),
    [
      "1. GET /r",
      "2. POST /",
      "3. POST /",
      "4. GET /r",
      "5. DELETE",
      "6. DELETE",
    ]
  );
  assert.match(messageOf(hookError), /^Not deleted: step 5, [^\n]*$/u);
});

test("typescript: only the results of the chain are printed", async () => {
  const ran = await run("typescript", CHAIN, [5, 6]);
  assert.match(ran.printed, /"rooms4"/u);
  assert.doesNotMatch(ran.printed, /"(?:assets|rooms)[56]"/u);
});

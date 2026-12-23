// A session cookie that a site hands to everyone who loads its page is no sign-in: the replay gets a new one from the server, and needs none
// from the user. A cookie that the recording does not show coming from the site still is one (lib/plan.ts, lib/openapi-sign-in.ts).

import assert from "node:assert/strict";
import { test } from "node:test";

import { cookieNote } from "../lib/codegen.ts";
import {
  chainOf,
  fromHar,
  openApiOf,
  postmanOf,
  toHar,
} from "../lib/recording.ts";
import type { Entry } from "../lib/types.ts";
import { harEntry } from "./helpers.ts";
import { FROM_NETWORK } from "./openapi-shared.ts";
import { recordingOf } from "./redact-shared.ts";

const SITE = "https://jobs.test";
const OTHER = "https://other.test";
const SESSION = "PHPSESSID=fake-session-1";

const pageLoad = ({
  second,
  method = "GET",
  url = `${SITE}/flashjobs`,
  sent = {},
  sets = `${SESSION}; path=/`,
}: {
  second: number;
  method?: string;
  url?: string;
  sent?: Record<string, string>;
  sets?: string;
}): Entry =>
  harEntry({
    method,
    url,
    second,
    resourceType: "document",
    headers: { ...FROM_NETWORK, ...sent },
    responseHeaders: { "Set-Cookie": sets },
    mimeType: "text/html",
    text: "<html></html>",
  });
const check = (second: number): Entry =>
  harEntry({
    method: "POST",
    url: `${SITE}/session_checker.php`,
    second,
    resourceType: "xhr",
    headers: {
      ...FROM_NETWORK,
      Cookie: `${SESSION}; _ga=fake-analytics`,
      "X-Requested-With": "XMLHttpRequest",
    },
    mimeType: "text/html",
    text: "ok",
  });

/** What each output says about the cookie of the recording `entries`. */
const outputsOf = (entries: Entry[]) => {
  const recording = recordingOf(entries);
  return {
    note: cookieNote(chainOf(recording).steps),
    collection: postmanOf(recording).text,
    draft: openApiOf([recording]).text,
  };
};
const needsCookie = ({ note, collection }: ReturnType<typeof outputsOf>) =>
  note.includes("QADADDY_COOKIE") && collection.includes("QADADDY_COOKIE");
const saysSignIn = ({ draft }: ReturnType<typeof outputsOf>) =>
  draft.includes("cookie-PHPSESSID") && draft.includes("a sign-in");

test("a session cookie that the site set on the load of its page is no sign-in: no output asks for QADADDY_COOKIE or names one", () => {
  const outputs = outputsOf([pageLoad({ second: 0 }), check(1), check(2)]);

  assert.equal(needsCookie(outputs), false);
  assert.equal(outputs.note, "");
  assert.ok(!outputs.collection.includes("QADADDY_COOKIE"));
  assert.ok(!outputs.draft.includes("cookie-PHPSESSID"));
  assert.ok(!outputs.draft.includes("a sign-in"));
});

test("a session cookie that the recording does not see the site hand out is still a sign-in, as before", () => {
  const outputs = outputsOf([check(1), check(2)]);

  assert.equal(needsCookie(outputs), true);
  assert.equal(saysSignIn(outputs), true);
});

for (const [what, load] of [
  [
    "the browser had the cookie already and sent it with the page load (a session older than the recording)",
    pageLoad({ second: 0, sent: { Cookie: SESSION } }),
  ],
  [
    "a form that the browser sent, which can be a sign-in, set it",
    pageLoad({ second: 0, method: "POST" }),
  ],
  [
    "the page of another site set it",
    pageLoad({ second: 0, url: `${OTHER}/flashjobs` }),
  ],
  ["a page load after the call set it", pageLoad({ second: 3 })],
  [
    "the page load set another cookie",
    pageLoad({ second: 0, sets: "lang=en; path=/" }),
  ],
] as const) {
  test(`a session cookie is still a sign-in when ${what}`, () => {
    const outputs = outputsOf([load, check(1), check(2)]);

    assert.equal(needsCookie(outputs), true);
    assert.equal(saysSignIn(outputs), true);
  });
}

test("a session cookie that a form sign-in set anew after the page load handed it out is a sign-in again", () => {
  const outputs = outputsOf([
    pageLoad({ second: 0 }),
    pageLoad({
      second: 1,
      method: "POST",
      url: `${SITE}/login`,
      sent: { Cookie: SESSION },
    }),
    check(2),
    check(3),
  ]);

  assert.equal(needsCookie(outputs), true);
  assert.equal(saysSignIn(outputs), true);
});

test("a session cookie that a recorded call set anew after the page load is kept by the jar, as one that call set", () => {
  const signIn = harEntry({
    method: "POST",
    url: `${SITE}/api/login`,
    second: 2,
    headers: { ...FROM_NETWORK, Cookie: SESSION },
    body: { user: "fake" },
    responseHeaders: { "Set-Cookie": "PHPSESSID=fake-session-9; path=/" },
  });

  const outputs = outputsOf([
    pageLoad({ second: 0 }),
    check(1),
    signIn,
    check(3),
  ]);

  assert.equal(needsCookie(outputs), false);
});

test("a saved recording keeps that the site handed out the cookie, so the opened file needs no QADADDY_COOKIE either", () => {
  const recording = recordingOf([pageLoad({ second: 0 }), check(1)]);

  const opened = fromHar(toHar(recording, { version: "1" }).text);

  assert.ok(!postmanOf(opened).text.includes("QADADDY_COOKIE"));
  assert.equal(cookieNote(chainOf(opened).steps), "");
  assert.deepEqual(openApiOf([opened]), openApiOf([recording]));
});

test("a saved file whose names of cookies are no list of texts is read as one without them", () => {
  const saved = JSON.parse(
    toHar(recordingOf([check(1)]), { version: "1" }).text
  );
  saved.log.entries[0]._pageCookies = [5, { name: "PHPSESSID" }];

  const opened = fromHar(JSON.stringify(saved));

  assert.ok(postmanOf(opened).text.includes("QADADDY_COOKIE"));
});

// What the panel takes of Chrome's network (panel-network.ts), followed into the outputs. A form that the browser sends to sign in, with a
// full page load, is taken with the page load before it when the form sent a cookie of that page; every other page load is not. The
// replay of such a form in each output is in form-sign-in.e2e.test.ts.

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { cookieNote } from "../lib/codegen.ts";
import {
  GENERATORS,
  chainOf,
  openApiOf,
  postmanOf,
  toHar,
} from "../lib/recording.ts";
import type { Entry } from "../lib/types.ts";
import { takeEarlierCalls, takeRequest } from "../panel-network.ts";
import { fromChrome, harEntry } from "./helpers.ts";
import { FROM_NETWORK } from "./openapi-shared.ts";
import { FORM, recordingOf } from "./redact-shared.ts";

const SITE = "https://jobs.test";
const PASSWORD = "fake-password-7731";
const HANDED_OUT = "PHPSESSID=fake-session-1";
const SIGNED_IN = "PHPSESSID=fake-session-2";
const PAGE_TEXT = "<html>fake page</html>";

const pageLoad = harEntry({
  url: `${SITE}/flashjobs`,
  second: 0,
  resourceType: "document",
  headers: FROM_NETWORK,
  responseHeaders: { "Set-Cookie": `${HANDED_OUT}; path=/` },
  mimeType: "text/html",
  text: PAGE_TEXT,
});
const signInForm = ({ setsCookie = true } = {}): Entry =>
  harEntry({
    method: "POST",
    url: `${SITE}/login`,
    second: 1,
    resourceType: "document",
    type: FORM,
    body: `user=fake&password=${PASSWORD}`,
    headers: { ...FROM_NETWORK, Cookie: HANDED_OUT },
    responseHeaders: setsCookie
      ? { "Set-Cookie": `${SIGNED_IN}; path=/; HttpOnly` }
      : {},
    mimeType: "text/html",
    text: PAGE_TEXT,
  });
const check = (second: number): Entry =>
  harEntry({
    method: "POST",
    url: `${SITE}/session_checker.php`,
    second,
    resourceType: "xhr",
    headers: { ...FROM_NETWORK, Cookie: SIGNED_IN },
    mimeType: "text/html",
    text: "ok",
  });

/** What the panel keeps of `entries`, each handed to it as Chrome hands a finished call. */
const captured = (entries: Entry[]): Entry[] => {
  const kept: Entry[] = [];
  for (const entry of entries) {
    takeRequest(fromChrome(entry), (taken) => kept.push(taken));
  }
  return kept;
};
const inPage = (entry: Entry): Entry => ({ ...entry, pageref: "page_1" });
const SIGN_IN_RECORDING = [pageLoad, signInForm(), check(2), check(3)];
const PATHS = [
  "/flashjobs",
  "/login",
  "/session_checker.php",
  "/session_checker.php",
];
const pathsOf = (entries: Entry[]): string[] =>
  entries.map(({ request }) => new URL(request.url).pathname);

afterEach(() => {
  Reflect.deleteProperty(globalThis, "chrome");
});

test("a form sign-in is taken with the page load that set the cookie it sent, and every output signs in with it", () => {
  const kept = captured(SIGN_IN_RECORDING);
  const recording = recordingOf(kept);

  const { steps, activeLinks } = chainOf(recording);
  const outputs = [
    ...Object.values(GENERATORS).map((generate) =>
      generate(steps, activeLinks)
    ),
    // the refusal test has no record to ask for here: it says so, and names no step
    postmanOf(recording).text,
    openApiOf([recording]).text,
    toHar(recording, { version: "1" }).text,
  ];

  assert.deepEqual(pathsOf(kept), PATHS);
  assert.equal(cookieNote(steps), "");
  for (const output of outputs) {
    assert.ok(output.includes("/login"));
    assert.ok(!output.includes("QADADDY_COOKIE"));
  }
});

test("a form that sends a password is taken also when its answer sets no cookie", () => {
  assert.deepEqual(pathsOf(captured([signInForm({ setsCookie: false })])), [
    "/login",
  ]);
});

test("a page load with no form sign-in after it is not taken", () => {
  assert.deepEqual(captured([pageLoad, check(2)]).length, 1);
});

test("Start takes only the calls of the API from before it, also from a log whose entries cannot give their answer", () => {
  const since = Date.parse("2026-12-14T18:01:00Z");
  const log = {
    pages: [{ id: "page_1" }],
    entries: [
      inPage(pageLoad),
      inPage(signInForm()),
      { ...fromChrome(check(2)), pageref: "page_1" },
      inPage(check(3)),
    ],
  };
  Object.assign(globalThis, {
    chrome: {
      devtools: {
        network: { getHAR: (give: (har: unknown) => void) => give(log) },
      },
    },
  });
  const kept: Entry[] = [];

  takeEarlierCalls(since, (entry) => kept.push(entry));

  assert.deepEqual(pathsOf(kept), PATHS);
  assert.ok(postmanOf(recordingOf(kept)).text.includes("/login"));
});

// The Playwright test and the clicks test start with the session that `qadaddy sign-in` saved, as storageState, when they are given its
// path and the recording has no sign-in that they can replay. Without the path, and for a recording that signs in by itself, the text is
// the one of before. All values are made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import { generatePlaywright } from "../lib/playwright.ts";
import { browserTest, chainOf } from "../lib/recording.ts";
import type { Entry } from "../lib/types.ts";
import {
  SIGNED_OUT,
  call,
  click,
  fill,
  open,
  password,
  recordingOf,
} from "./browser-recordings.ts";

const SESSION = ".qadaddy/session.json";
const LOADS = 'test.use({ storageState: ".qadaddy/session.json" });';

const withCookie = call(1.1, "GET", "/api/rooms", {
  headers: { Cookie: "sid=made-up-recorded-1" },
  response: { data: [] },
});
const withToken = call(1.1, "GET", "/api/rooms", {
  headers: { Authorization: "Bearer made-up-token-1" },
  response: { data: [] },
});
const signIn = call(0.5, "POST", "/api/sign-in", {
  body: { email: "demo@example.com", password: "made-up-pass-1" },
  responseHeaders: { "Set-Cookie": "sid=made-up-live-2; Path=/" },
  response: { ok: true },
});
// A cookie that an answer set, with no password: the sign-in by its cookie.
const startsSession = call(0.5, "POST", "/api/session", {
  responseHeaders: { "Set-Cookie": "sid=made-up-live-2; Path=/" },
  response: { ok: true },
});
// A password sign-in whose answer sets no cookie, before a call that sends a cookie the browser had: the cookie is a recorded one.
const signInWithoutCookie = call(0.5, "POST", "/api/sign-in", {
  body: { email: "demo@example.com", password: "made-up-pass-1" },
  response: { ok: true },
});
const afterIt = call(1.1, "GET", "/api/rooms", {
  headers: { Cookie: "sid=made-up-live-2" },
  response: { data: [] },
});

const clicksTest = (
  entries: Entry[],
  events: unknown[],
  session?: string
): ReturnType<typeof browserTest> =>
  browserTest(recordingOf(entries, events), { redact: false, session });

const apiTest = (entries: Entry[], session?: string): string => {
  const { steps, activeLinks } = chainOf(recordingOf(entries, []));
  return generatePlaywright(steps, activeLinks, { redact: false, session });
};

/** Checks that the line is in the text once, before the test. */
const checkLoads = (text: string, title: string): void => {
  const lines = text.split("\n");
  const at = lines.indexOf(LOADS);
  assert.ok(at !== -1, text);
  assert.equal(lines.lastIndexOf(LOADS), at);
  assert.ok(at < lines.findIndex((line) => line.startsWith(`test('${title}'`)));
};

test("a clicks test of a recording made after the sign-in starts with the saved session, and does not say that it starts signed out", () => {
  for (const entry of [withCookie, withToken]) {
    const { text, note } = clicksTest(
      [entry],
      [open(1), click(5, "Menu")],
      SESSION
    );

    checkLoads(text, "repeats the recorded clicks");
    assert.equal(note, "");
    assert.ok(!text.includes(SIGNED_OUT), text);
  }
});

test("a clicks test without the path of the session is as before: it says that it starts signed out and loads nothing", () => {
  const { text, note } = clicksTest([withCookie], [open(1), click(5, "Menu")]);

  assert.equal(note, SIGNED_OUT);
  assert.ok(text.includes(`// ${SIGNED_OUT}\n`));
  assert.ok(!text.includes("storageState"), text);
});

test("a clicks test of a recording made after the sign-in that types another secret, such as an API key, still starts with the saved session", () => {
  const { text, note } = clicksTest(
    [withCookie],
    [open(1), fill(2, "api_key", "made-up-key-1"), click(5, "Save")],
    SESSION
  );

  assert.match(text, /QADADDY_API_KEY/u);
  checkLoads(text, "repeats the recorded clicks");
  assert.equal(note, "");
});

test("a clicks test that types the password signs in by itself and does not load the session", () => {
  const events = [
    open(0),
    password(0.5),
    click(1, "Sign in"),
    click(5, "Menu"),
  ];
  const { text } = clicksTest([withCookie], events, SESSION);

  assert.equal(text, clicksTest([withCookie], events).text);
  assert.ok(!text.includes("storageState"), text);
});

test("a Playwright test of a recording that sends the recorded cookie and signs in nowhere starts with the saved session", () => {
  const text = apiTest([withCookie], SESSION);

  checkLoads(text, "replays the recorded chain");
  // The recorded cookie is still sent as QADADDY_COOKIE, which Playwright sends in place of a stored one.
  assert.match(text, /process\.env\.QADADDY_COOKIE/u);
});

test("a Playwright test without the path of the session is as before", () => {
  assert.ok(!apiTest([withCookie]).includes("storageState"));
});

test("a Playwright test of a recording that signs in by itself, or sends no recorded cookie, does not load the session", () => {
  for (const entries of [
    [signIn, afterIt],
    [startsSession, afterIt],
    [signInWithoutCookie, withCookie],
    [withToken],
  ]) {
    const text = apiTest(entries, SESSION);

    assert.equal(text, apiTest(entries));
    assert.ok(!text.includes("storageState"), text);
  }
});

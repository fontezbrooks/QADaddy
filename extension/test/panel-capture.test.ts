// What the panel takes of Chrome's network (panel-network.ts), followed into the outputs. A form that the browser sends to sign in is no
// call of the API and is never sent again, but the cookie its answer sets is the sign-in that the calls after it send.

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { cookieNote } from "../lib/codegen.ts";
import {
  GENERATORS,
  chainOf,
  openApiOf,
  postmanOf,
  refusalTest,
  toHar,
} from "../lib/recording.ts";
import type { Entry } from "../lib/types.ts";
import { takeEarlierCalls, takeRequest } from "../panel-network.ts";
import type { Finished } from "../panel-network.ts";
import { harEntry } from "./helpers.ts";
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

// An entry as Chrome hands it to the listener, with every field of HAR 1.2: it gives its answer only through getContent.
const fromChrome = ({
  _resourceType,
  startedDateTime = "",
  time = 0,
  request,
  response,
}: Entry): Finished => {
  const { mimeType = "", text } = response?.content ?? {};
  return {
    _resourceType: _resourceType === "document" ? "document" : "xhr",
    startedDateTime,
    time,
    request: {
      method: request.method,
      url: request.url,
      httpVersion: "HTTP/1.1",
      cookies: [],
      headers: request.headers ?? [],
      queryString: [],
      headersSize: -1,
      bodySize: -1,
      ...(request.postData
        ? {
            postData: {
              mimeType: request.postData.mimeType ?? "",
              text: request.postData.text ?? "",
            },
          }
        : {}),
    },
    response: {
      status: response?.status ?? 200,
      statusText: "",
      httpVersion: "HTTP/1.1",
      cookies: [],
      headers: response?.headers ?? [],
      content: { size: 0, mimeType },
      redirectURL: "",
      headersSize: -1,
      bodySize: -1,
    },
    getContent: (give) => {
      give(text ?? null, "");
    },
  };
};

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

afterEach(() => {
  Reflect.deleteProperty(globalThis, "chrome");
});

test("a form sign-in that sets the session cookie anew after the page load handed one out still makes every output ask for QADADDY_COOKIE", () => {
  const recording = recordingOf(captured(SIGN_IN_RECORDING));

  const draft = openApiOf([recording]).text;

  assert.ok(cookieNote(chainOf(recording).steps).includes("QADADDY_COOKIE"));
  assert.ok(postmanOf(recording).text.includes("QADADDY_COOKIE"));
  assert.ok(draft.includes("cookie-PHPSESSID"));
  assert.ok(draft.includes("a sign-in"));
});

test("the form is kept only as the proof of its cookie: no output sends it, and neither its fields nor its page are kept or saved", () => {
  const kept = captured(SIGN_IN_RECORDING);
  const recording = recordingOf(kept);

  const { steps, activeLinks } = chainOf(recording);
  const outputs = [
    ...Object.values(GENERATORS).map((generate) =>
      generate(steps, activeLinks)
    ),
    refusalTest(recording).text,
    postmanOf(recording).text,
    openApiOf([recording]).text,
    toHar(recording, { version: "1" }).text,
  ];

  assert.deepEqual(
    steps.map(({ url }) => new URL(url).pathname),
    ["/session_checker.php", "/session_checker.php"]
  );
  assert.ok(kept.some(({ request }) => request.url === `${SITE}/login`));
  assert.ok(!JSON.stringify(kept).includes(PASSWORD));
  assert.ok(!JSON.stringify(kept).includes(PAGE_TEXT));
  for (const output of outputs) {
    assert.ok(!output.includes("/login"));
    assert.ok(!output.includes(PASSWORD));
  }
});

test("a form whose answer sets no cookie is not taken", () => {
  assert.deepEqual(captured([signInForm({ setsCookie: false })]), []);
});

test("Start takes the page load and the form sign-in from before it in the same way, also from a log whose entries cannot give their answer", () => {
  const since = Date.parse("2026-12-14T18:01:00Z");
  const log = {
    pages: [{ id: "page_1" }],
    entries: [
      inPage(pageLoad),
      inPage(signInForm()),
      { ...fromChrome(check(2)), pageref: "page_1" },
      inPage(check(3)),
      inPage(signInForm({ setsCookie: false })),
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

  assert.deepEqual(
    kept.map(({ request }) => new URL(request.url).pathname),
    ["/flashjobs", "/login", "/session_checker.php", "/session_checker.php"]
  );
  assert.ok(!JSON.stringify(kept).includes(PASSWORD));
  assert.ok(!JSON.stringify(kept).includes(PAGE_TEXT));
  assert.ok(postmanOf(recordingOf(kept)).text.includes("QADADDY_COOKIE"));
});

// A public site with no sign-in, shaped like a recording of a job board: the page load hands out a PHP session cookie, the page calls two
// files while it loads, asks a third one three times by a timer, and a search sends a form. The calls send the session that the browser had,
// and nobody copies it by hand. All values here are made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import { openApiOf, postmanOf, valuesOf } from "../lib/recording.ts";
import type { Entry, Recording } from "../lib/types.ts";
import { get, harEntry, listOf, parse } from "./helpers.ts";
import { FROM_NETWORK, pathsIn } from "./openapi-shared.ts";
import { ran } from "./postman-shared.ts";
import { TOOLS } from "./postman-stand-in.ts";
import { recordingOf } from "./redact-shared.ts";

const SITE = "https://jobs.test";
const FORM = "application/x-www-form-urlencoded; charset=UTF-8";
const SENT = {
  ...FROM_NETWORK,
  Cookie: "PHPSESSID=fake-session-2; _ga=fake-analytics",
  "X-Requested-With": "XMLHttpRequest",
};

/** The values of a file of saved values, by name. */
const valuesIn = (text: string): Record<string, string> =>
  Object.fromEntries(
    listOf(get(parse(text), "values"), "the values").map((one) => [
      String(get(one, "key")),
      String(get(one, "value")),
    ])
  );

const xhr = (
  second: number,
  method: string,
  path: string,
  {
    body,
    mimeType = "text/html",
    text = "1",
  }: { body?: string; mimeType?: string; text?: string } = {}
): Entry =>
  harEntry({
    method,
    url: `${SITE}${path}`,
    second,
    resourceType: "xhr",
    headers: SENT,
    ...(body === undefined ? {} : { body, type: FORM }),
    mimeType,
    text,
  });

const RECORDING: Recording = {
  ...recordingOf([
    harEntry({
      url: `${SITE}/flashjobs`,
      second: 0,
      resourceType: "document",
      headers: FROM_NETWORK,
      responseHeaders: { "Set-Cookie": "PHPSESSID=fake-session-2; path=/" },
      mimeType: "text/html",
      text: "<html></html>",
    }),
    xhr(1, "POST", "/aJaxsavedsearch.php", {
      body: "action=get",
      mimeType: "application/json",
      text: '{"status":"none"}',
    }),
    xhr(1, "GET", "/aJaxupdate_objectcounts.php"),
    harEntry({
      method: "POST",
      url: "https://analytics.test/g/collect",
      second: 2,
      resourceType: "fetch",
    }),
    xhr(4, "POST", "/session_checker.php"),
    xhr(6, "POST", "/session_checker.php"),
    xhr(14, "POST", "/session_checker.php"),
    xhr(15, "POST", "/aJaxsearchflashjob.php", {
      body: "searchTerm=nurse&loc=Austin&pay=any",
    }),
  ]),
  origins: [SITE],
};

test("the collection replays every call of the site, the three equal ones three times, and the file of saved values holds the session", () => {
  const { text, count } = postmanOf(RECORDING);
  const items = get(parse(text), "item");

  assert.equal(count, 6);
  assert.deepEqual(
    Array.isArray(items) ? items.map((item) => get(item, "name")) : [],
    [
      "1. POST /aJaxsavedsearch.php",
      "2. GET /aJaxupdate_objectcounts.php",
      "3. POST /session_checker.php",
      "4. POST /session_checker.php",
      "5. POST /session_checker.php",
      "6. POST /aJaxsearchflashjob.php",
    ]
  );
  assert.ok(!text.includes("fake-session-2"));
  assert.equal(
    valuesIn(valuesOf(RECORDING)?.text ?? "{}").QADADDY_COOKIE,
    SENT.Cookie
  );
});

test("the OpenAPI draft has a path for each file", () => {
  const { text } = openApiOf([RECORDING]);
  const file = parse(text);

  assert.deepEqual(pathsIn(file).toSorted(), [
    "/aJaxsavedsearch.php",
    "/aJaxsearchflashjob.php",
    "/aJaxupdate_objectcounts.php",
    "/session_checker.php",
  ]);
});

for (const tool of TOOLS) {
  test(`in ${tool} the collection runs with the saved values as its environment, and sends the session that the browser had`, async () => {
    const { text } = postmanOf(RECORDING);
    const set = {
      QADADDY_COOKIE:
        valuesIn(valuesOf(RECORDING)?.text ?? "{}").QADADDY_COOKIE ?? "",
    };

    const { sent, failures, isPassed } = await ran(
      text,
      tool,
      [
        { status: 200, body: { status: "none" } },
        ...Array.from({ length: 5 }, () => ({ status: 200, body: "1" })),
      ],
      { set }
    );

    assert.deepEqual(failures, []);
    assert.equal(isPassed, true);
    assert.deepEqual(
      sent.map(({ headers }) => headers.Cookie),
      Array.from({ length: 6 }, () => SENT.Cookie)
    );
  });
}

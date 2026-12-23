// What Start takes from the calls the open page made before it (lib/har.ts): Chrome's log of the page, from getHAR(). A page calls its API
// while it loads, before anybody can press Start, and those calls belong to the recording too.

import assert from "node:assert/strict";
import { test } from "node:test";

import { isPageLoad, loadedBefore } from "../lib/har.ts";

const SITE = "https://jobs.test";
const at = (time: string): string => `2026-12-23T21:31:${time}Z`;
const START = Date.parse(at("21.000"));

const call = (
  path: string,
  {
    started,
    time = 40,
    method = "POST",
    type = "xhr",
    status = 200,
    page = "page_2",
  }: {
    started: string;
    time?: number;
    method?: string;
    type?: string;
    status?: number;
    page?: string;
  }
) => ({
  pageref: page,
  _resourceType: type,
  startedDateTime: at(started),
  time,
  request: { method, url: `${SITE}${path}`, headers: [] },
  response: { status, headers: [], content: {} },
});

const PAGES = [
  { id: "page_1", startedDateTime: at("01.000") },
  { id: "page_2", startedDateTime: at("16.234") },
];
const pathsOf = (entries: { request: { url: string } }[]): string[] =>
  entries.map(({ request }) => new URL(request.url).pathname);

test("the calls the page made while it loaded, before Start, are taken, with the load of the page", () => {
  const log = {
    pages: PAGES,
    entries: [
      call("/flashjobs", {
        started: "16.233",
        method: "GET",
        type: "document",
      }),
      call("/aJaxsavedsearch.php", { started: "16.721" }),
      call("/aJaxupdate_objectcounts.php", {
        started: "16.721",
        method: "GET",
      }),
      call("/session_checker.php", { started: "19.983" }),
    ],
  };

  assert.deepEqual(pathsOf(loadedBefore(log, START)), [
    "/flashjobs",
    "/aJaxsavedsearch.php",
    "/aJaxupdate_objectcounts.php",
    "/session_checker.php",
  ]);
});

test("a call that had its answer only after the listener was there is left to the listener, so it does not come twice", () => {
  const log = {
    pages: PAGES,
    entries: [
      call("/session_checker.php", { started: "19.983" }),
      call("/session_checker.php", { started: "20.990", time: 30 }),
    ],
  };

  assert.equal(loadedBefore(log, START).length, 1);
});

test("the calls of an earlier page, which Chrome keeps with Preserve log, are not taken", () => {
  const log = {
    pages: PAGES,
    entries: [
      call("/old", { started: "02.000", page: "page_1" }),
      call("/session_checker.php", { started: "19.983" }),
    ],
  };

  assert.deepEqual(pathsOf(loadedBefore(log, START)), ["/session_checker.php"]);
});

test("a call that has no answer yet is not taken: the listener gets it when it ends", () => {
  const log = {
    pages: PAGES,
    entries: [call("/slow", { started: "17.000", status: 0, time: 0 })],
  };

  assert.deepEqual(loadedBefore(log, START), []);
});

for (const [what, log] of Object.entries({
  "a log without pages": { entries: [call("/a", { started: "17.000" })] },
  "a log without entries": { pages: PAGES },
  "no log at all": undefined,
  "entries that are no entries": {
    pages: PAGES,
    entries: [5, { pageref: "page_2" }],
  },
})) {
  test(`${what} gives nothing`, () => {
    assert.deepEqual(loadedBefore(log, START), []);
  });
}

for (const [what, entry, expected] of [
  [
    "a GET of a document",
    call("/flashjobs", { started: "16.233", method: "GET", type: "document" }),
    true,
  ],
  [
    "a form sent by the browser, which can be a sign-in",
    call("/login", { started: "16.233", type: "document" }),
    false,
  ],
  [
    "a call of the page's script",
    call("/a", { started: "16.233", method: "GET" }),
    false,
  ],
  [
    "a document that is no address on the web",
    {
      ...call("/x", { started: "16.233", method: "GET", type: "document" }),
      request: { method: "GET", url: "data:text/html,x", headers: [] },
    },
    false,
  ],
] as const) {
  test(`${what} is ${expected ? "" : "not "}the load of a page`, () => {
    assert.equal(isPageLoad(entry), expected);
  });
}

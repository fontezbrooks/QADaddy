// The browser test that also looks for accessibility problems (lib/browser-accessibility.ts), as text: only when asked, where a page is
// scanned and what it is called. What the scans make of a result is in accessibility-known.test.ts.

import assert from "node:assert/strict";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";

import type { BrowserTest } from "../lib/browser-test.ts";
import { browserTest } from "../lib/recording.ts";
import {
  ID,
  SITE,
  click,
  event,
  fill,
  open,
  password,
  recordingOf,
  refresh,
} from "./browser-recordings.ts";

const scanned = (events: unknown[]): BrowserTest =>
  browserTest(recordingOf([], events), { accessibility: {} });
/** An event on another page of the site. */
const on = <T extends object>(path: string, action: T) => ({
  ...action,
  page: `${SITE}${path}`,
});
/** The steps and the scans of a test, in their order. */
const order = ({ text }: BrowserTest): string[] =>
  [
    ...text.matchAll(
      /^ {2}(?:await test\.step\((?<step>"(?:[^"\\]|\\.)*")|await scan\(problems, (?<scan>"(?:[^"\\]|\\.)*")\);$|(?<told>tellProblems\(problems\));$)/gmu
    ),
  ].map(({ groups = {} }) =>
    String(JSON.parse(groups.step ?? groups.scan ?? '"told"'))
  );
/** The pages that a test scans. */
const pagesOf = (found: BrowserTest): string[] =>
  order(found).filter((name) => /^[/a-z.]+\S*$/u.test(name) && name !== "told");
const isCode = (text: string): boolean => {
  stripTypeScriptTypes(text.replaceAll(/^import .*$/gmu, ""));
  return true;
};

// ---------- only when asked ----------

test("without being asked for, the scans change no sign of the test, with pictures and without", () => {
  const recording = recordingOf(
    [refresh(1.5)],
    [open(1), password(2), click(4, "Sign in"), on("/rooms", click(9, "Add"))]
  );
  for (const isVisual of [true, false]) {
    const plain = browserTest(recording, { isVisual });

    assert.equal(
      browserTest(recording, { isVisual, accessibility: undefined }).text,
      plain.text
    );
    assert.doesNotMatch(plain.text, /axe|accessib|scan\(/iu);
    assert.notEqual(
      browserTest(recording, { isVisual, accessibility: {} }).text,
      plain.text
    );
  }
});

test("a recording without clicks has no browser test and no scans", () => {
  const { run, text } = scanned([open(1)]);

  assert.equal(run, null);
  assert.doesNotMatch(text, /axe/iu);
});

// ---------- when a page is scanned ----------

test("one page is scanned once, after the last step, and then the test says what it knows", () => {
  assert.deepEqual(
    order(scanned([open(1), click(2, "Menu"), click(3, "Save")])),
    [`Open ${SITE}/`, 'Click "Menu"', 'Click "Save"', "/", "told"]
  );
});

test("several pages are each scanned before the click that leads to another one, and the last one at the end", () => {
  const events = [
    open(1, `${SITE}/sign-in`),
    on("/sign-in", fill(2, "Name", "Ada")),
    on("/sign-in", click(3, "Sign in")),
    on("/rooms", click(5, "Open the first")),
    on("/rooms/first", click(7, "Book")),
  ];

  assert.deepEqual(order(scanned(events)), [
    `Open ${SITE}/sign-in`,
    'Type "Ada" in "Name"',
    "/sign-in",
    'Click "Sign in"',
    "/rooms",
    'Click "Open the first"',
    'Click "Book"',
    "/rooms/first",
    "told",
  ]);
});

test("a page that is reached two times is scanned each time under the same name", () => {
  assert.deepEqual(
    pagesOf(
      scanned([
        open(1, `${SITE}/rooms`),
        on("/rooms", click(2, "Help")),
        on("/help", click(4, "Rooms")),
        on("/rooms", click(6, "Print")),
      ])
    ),
    ["/rooms", "/help", "/rooms"]
  );
});

test("a page that changes without a new address is scanned once, at its end", () => {
  assert.deepEqual(
    pagesOf(
      scanned([
        open(1, `${SITE}/rooms`),
        on("/rooms", click(2, "Details")),
        on("/rooms?tab=2", click(4, "Close")),
      ])
    ),
    ["/rooms"]
  );
});

test("with pictures too, each page has both: the picture first, at the same places", () => {
  const { text } = browserTest(
    recordingOf(
      [],
      [
        open(1, `${SITE}/a`),
        on("/a", click(2, "B")),
        on("/b", click(4, "C")),
        on("/b", event("frame", 5, { element: { tag: "iframe", name: "x" } })),
      ]
    ),
    { isVisual: true, accessibility: {} }
  );

  assert.deepEqual(
    [
      ...text.matchAll(
        /^ {2}await (?<what>look|scan)\(\w+, (?<name>.*)\);$/gmu
      ),
    ].map(([, what, name]) => `${what} ${name}`),
    ['look "01-a.png"', 'scan "/a"', 'look "02-b-end.png"', 'scan "/b"']
  );
  assert.ok(isCode(text));
});

// ---------- the name of a page ----------

test("a page is called by its recorded path, with * for an id, without what is behind ?, and with its place behind # when that is a path", () => {
  for (const [path, name] of [
    [`/rooms/${ID}/edit?token=abc#top`, "/rooms/*/edit"],
    ["/orders/1234567", "/orders/*"],
    ["/#/rooms?from=x", "/#/rooms"],
    [`/app#!/rooms/${ID}`, "/app#!/rooms/*"],
  ] as const) {
    assert.deepEqual(
      pagesOf(scanned([open(1, `${SITE}${path}`), on(path, click(2, "Save"))])),
      [name]
    );
  }
});

test("a page of another site has the name of that site in front, so that two sites never share a page", () => {
  assert.deepEqual(
    pagesOf(
      scanned([
        open(1, `${SITE}/card`),
        on("/card", click(2, "Pay")),
        open(20, "https://pay.test/card"),
        { ...click(22, "Done"), page: "https://pay.test/card" },
      ])
    ),
    ["/card", "pay.test/card"]
  );
});

test("the address of a page never becomes code, and a very long one is cut", () => {
  for (const path of [
    "/a%22%27%60b",
    "/a'b`c",
    "/$%7Bprocess.exit(1)%7D",
    `/#/\${process.exit(1)}\`'\\`,
    "/#/a\u2028b\nc",
    "/a%E2%80%A8b%0Ac",
    `/${"r\u00E4ume/".repeat(400)}`,
  ]) {
    const { text } = scanned([
      open(1, `${SITE}${path}`),
      { ...click(2, "Save"), page: new URL(`${SITE}${path}`).href },
    ]);
    const [, name = ""] =
      /^ {2}await scan\(problems, (?<name>".*")\);$/mu.exec(text) ?? [];
    const page = String(JSON.parse(name));

    assert.ok(isCode(text), path);
    assert.ok(page.length <= 200, page);
    assert.doesNotMatch(page, /[\p{Cc}\u2028\u2029]/u);
  }
});

// ---------- what the test brings with it ----------

const limitOf = (script: string): number =>
  Number(
    /test\.setTimeout\((?<ms>[\d_]+)\)/u.exec(script)?.[1]?.replaceAll("_", "")
  );

test("a test without variables and without a checked call brings all that a scan needs, with more time for each scan", () => {
  const events = [
    open(1, `${SITE}/a`),
    on("/a", click(2, "B")),
    on("/b", click(4, "C")),
  ];
  const { text } = scanned(events);

  assert.match(
    text,
    /^import \{ test, expect, type Page, type Request \} from '@playwright\/test';\nimport \{ AxeBuilder \} from '@axe-core\/playwright';$/mu
  );
  assert.ok(isCode(text));
  assert.equal(
    limitOf(text) - limitOf(browserTest(recordingOf([], events)).text),
    80_000
  );
});

test("no value of a variable and nothing of the recording but the names of pages and the file is handed to a scan", () => {
  const { text } = browserTest(
    recordingOf([], [open(1), password(2), click(4, "Sign in")]),
    { accessibility: {} }
  );

  assert.match(text, /QADADDY_PASSWORD/u);
  assert.match(text, /^ {2}const problems = watchProblems\(page\);$/mu);
  assert.deepEqual(
    [...text.matchAll(/process\.env\.(?<name>\w+)/gu)]
      .map(([, name]) => name)
      .filter((name) => !/^(?:QADADDY_|BASE_URL)/u.test(String(name))),
    []
  );
});

test("the place of the known problems is a text, whatever the name of the recording is", () => {
  const known = `../a\`\${process.exit(1)}"'\n\u2028/rooms.har.json-x.json`;

  const { text } = browserTest(recordingOf([], [open(1), click(2, "Save")]), {
    accessibility: { known },
  });

  const [, code = ""] =
    /^ {2}const problems = watchProblems\(page, (?<code>"(?:[^"\\]|\\.)*")\);$/mu.exec(
      text
    ) ?? [];
  assert.equal(JSON.parse(code), known);
  assert.ok(isCode(text));
});

test("the top of the test says that axe finds only a part, and what to install", () => {
  const { text } = scanned([open(1), click(2, "Save")]);

  assert.match(
    text,
    /^\/\/ .*npm install -D @axe-core\/playwright.*only a part.*does not mean that the site is accessible/mu
  );
});

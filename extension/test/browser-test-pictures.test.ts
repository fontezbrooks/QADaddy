// The pictures of the browser test (lib/browser-pictures.ts) as text: where one is taken, what it is called and which values it covers.
// What a real browser makes of it is in demo/tests/visual.spec.ts.

import assert from "node:assert/strict";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";

import type { BrowserTest } from "../lib/browser-test.ts";
import { browserTest } from "../lib/recording.ts";
import type { Entry } from "../lib/types.ts";
import {
  ID,
  SITE,
  byText,
  call,
  click,
  event,
  fill,
  inRow,
  open,
  password,
  recordingOf,
  refresh,
} from "./browser-recordings.ts";

const NO_CALLS: Entry[] = [];
const visual = (events: unknown[], entries = NO_CALLS): BrowserTest =>
  browserTest(recordingOf(entries, events), { isVisual: true });
/** An event on another page of the site. */
const on = <T extends object>(path: string, action: T) => ({
  ...action,
  page: `${SITE}${path}`,
});
/** The steps and the pictures of a test, in their order. */
const order = ({ text }: BrowserTest): string[] =>
  [
    ...text.matchAll(
      /^ {2}(?:await test\.step\((?<step>"(?:[^"\\]|\\.)*")|const .* = await test\.step\((?<named>"(?:[^"\\]|\\.)*")|await look\(pictures, (?<picture>"[^"]*")\);$)/gmu
    ),
  ].map(({ groups = {} }) =>
    String(
      JSON.parse(groups.step ?? groups.named ?? groups.picture ?? '"none"')
    )
  );

// ---------- only when asked ----------

test("without being asked for, pictures change no sign of the test", () => {
  const recording = recordingOf(
    [refresh(1.5)],
    [open(1), password(2), click(4, "Sign in"), on("/rooms", click(9, "Add"))]
  );

  const plain = browserTest(recording);

  assert.equal(browserTest(recording, { isVisual: false }).text, plain.text);
  assert.deepEqual(plain.pictures, []);
  assert.doesNotMatch(plain.text, /look\(|toHaveScreenshot|pictures/iu);
  assert.notEqual(browserTest(recording, { isVisual: true }).text, plain.text);
});

test("a recording without clicks has no browser test and no pictures", () => {
  const { run, pictures } = visual([open(1)]);

  assert.deepEqual([run, pictures], [null, []]);
});

// ---------- when a picture is taken ----------

test("one page: one picture, after the last step", () => {
  const found = visual([open(1), click(2, "Menu"), click(3, "Save")]);

  assert.deepEqual(order(found), [
    `Open ${SITE}/`,
    'Click "Menu"',
    'Click "Save"',
    "01-home-end.png",
  ]);
  assert.deepEqual(found.pictures, ["01-home-end.png"]);
});

test("several pages: one before each click that leads to another page, and one at the end", () => {
  const found = visual([
    open(1, `${SITE}/sign-in`),
    on("/sign-in", fill(2, "Name", "Ada")),
    on("/sign-in", click(3, "Sign in")),
    on("/rooms", click(5, "Open the first")),
    on("/rooms/first", click(7, "Book")),
  ]);

  assert.deepEqual(order(found), [
    `Open ${SITE}/sign-in`,
    'Type "Ada" in "Name"',
    "01-sign-in.png",
    'Click "Sign in"',
    "02-rooms.png",
    'Click "Open the first"',
    'Click "Book"',
    "03-rooms-first-end.png",
  ]);
  assert.deepEqual(found.pictures, [
    "01-sign-in.png",
    "02-rooms.png",
    "03-rooms-first-end.png",
  ]);
});

test("a page that is reached two times has a picture of its own each time", () => {
  const { pictures } = visual([
    open(1, `${SITE}/rooms`),
    on("/rooms", click(2, "Help")),
    on("/help", click(4, "Rooms")),
    on("/rooms", click(6, "Help")),
    on("/help", click(8, "Print")),
  ]);

  assert.deepEqual(pictures, [
    "01-rooms.png",
    "02-help.png",
    "03-rooms.png",
    "04-help-end.png",
  ]);
});

test("a page that changes without a new address, or with a new query only, has one picture. A place behind # that is a path is a page", () => {
  const same = visual([
    open(1, `${SITE}/rooms`),
    on("/rooms", click(2, "Details")),
    on("/rooms?tab=2", click(4, "Prices")),
    on("/rooms?tab=3#top", click(6, "Close")),
  ]);
  const routed = visual([
    open(1, `${SITE}/#/rooms`),
    on("/#/rooms", click(2, "Help")),
    on("/#/help?from=rooms", click(4, "Print")),
  ]);

  assert.deepEqual(same.pictures, ["01-rooms-end.png"]);
  assert.deepEqual(routed.pictures, ["01-rooms.png", "02-help-end.png"]);
});

test("a page that a person opened by its address: the picture of the page before comes after its last click", () => {
  const found = visual([
    open(1, `${SITE}/rooms`),
    on("/rooms", click(2, "Save")),
    open(20, `${SITE}/help`),
    on("/help", click(22, "Print")),
  ]);

  assert.deepEqual(order(found), [
    `Open ${SITE}/rooms`,
    'Click "Save"',
    "01-rooms.png",
    `Open ${SITE}/help`,
    'Click "Print"',
    "02-help-end.png",
  ]);
});

test("a page that was only opened has its picture too, but not one that moved on by itself", () => {
  const opened = visual([
    open(1, `${SITE}/rooms`),
    open(20, `${SITE}/help`),
    on("/help", click(22, "Print")),
  ]);
  const movedOn = visual([
    open(1, `${SITE}/start`),
    on("/help", click(22, "Print")),
  ]);

  assert.deepEqual(order(opened).slice(0, 3), [
    `Open ${SITE}/rooms`,
    "01-rooms.png",
    `Open ${SITE}/help`,
  ]);
  assert.deepEqual(movedOn.pictures, ["01-help-end.png"]);
});

test("a page at another address, whose click may be missing: the picture comes before the last click, which can have led there", () => {
  const found = visual([
    open(1, `${SITE}/rooms`),
    on("/rooms", click(2, "Pay")),
    open(20, "https://pay.test/card"),
    { ...click(22, "Done"), page: "https://pay.test/card" },
  ]);

  assert.deepEqual(order(found), [
    `Open ${SITE}/rooms`,
    "01-rooms.png",
    'Click "Pay"',
    "Open https://pay.test/card",
    'Click "Done"',
    "02-card-end.png",
  ]);
});

test("something in a frame that was not recorded is no step and changes no picture", () => {
  const frame = event("frame", 3, {
    element: { tag: "iframe", name: "Card" },
  });

  const { pictures } = visual([
    open(1, `${SITE}/pay`),
    on("/pay", click(2, "Card")),
    on("/pay", frame),
  ]);

  assert.deepEqual(pictures, ["01-pay-end.png"]);
});

// ---------- the name ----------

const NAME = /^\d{2,}-[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*\.png$/u;
const isCode = (text: string): boolean => {
  stripTypeScriptTypes(text.replace(/^import .*$/mu, ""));
  return true;
};

test("the address of a page never becomes code and never leaves the folder", () => {
  for (const [path, name] of [
    ["/..%2f..%2fetc/passwd", "01-etc-passwd-end.png"],
    ["/a%22%27%60b", "01-a-b-end.png"],
    ["/$%7Bprocess.exit(1)%7D", "01-process-exit-1-end.png"],
    ["/a%E2%80%A8b%0Ac", "01-a-b-c-end.png"],
    ["/a%00b%5Cc", "01-a-b-c-end.png"],
    ["/%7Barg%7D/%7Bext%7D/$1", "01-arg-ext-1-end.png"],
    ["/%E0%A4%A", "01-E0-A4-A-end.png"],
    ["/...", "01-home-end.png"],
    ["/Besprechungsr%C3%A4ume", "01-Besprechungsräume-end.png"],
    [`/rooms/${ID}/edit`, "01-rooms-id-edit-end.png"],
    ["/orders/1234567", "01-orders-id-end.png"],
  ] as const) {
    const { pictures, text } = visual([
      open(1, `${SITE}${path}`),
      on(path, click(2, "Save")),
    ]);

    assert.deepEqual(pictures, [name]);
    assert.match(name, NAME);
    assert.ok(isCode(text));
  }
});

test("a very long address gives a short name", () => {
  const path = `/${"r\u00E4ume/".repeat(400)}`;

  const { pictures } = visual([
    open(1, `${SITE}${path}`),
    on(path, click(2, "Save")),
  ]);

  assert.equal(pictures.length, 1);
  assert.match(String(pictures[0]), NAME);
  assert.ok(String(pictures[0]).length <= 60, String(pictures[0]));
});

test("the title and the text of the page are in no name", () => {
  const { pictures } = visual([
    open(1),
    click(2, `\`$${"{process.exit(1)}"}\` '"\u2028../../x`),
  ]);

  assert.deepEqual(pictures, ["01-home-end.png"]);
});

// ---------- what is covered ----------

test("the values of all variables are covered: a typed password, the address of the account and the id of an old record", () => {
  const { text } = visual(
    [
      open(1),
      event("fill", 1.8, {
        element: { tag: "input", name: "Email" },
        ref: "field:Email",
        field: "email",
        value: "ada@example.com",
        locator: { by: "label", name: "Email" },
      }),
      password(2),
      click(4, "Sign in"),
      click(9, "Add", inRow(byText(ID))),
    ],
    [
      call(4.1, "POST", "/api/auth/sign-in/email", {
        body: { email: "ada@example.com", password: "pw-of-ada" },
        response: { ok: true },
      }),
      refresh(5),
    ]
  );

  const given = /watchPictures\(page, \[(?<names>[^\]]+)\]\);$/mu.exec(text);
  assert.deepEqual(given?.groups?.["names"]?.split(", ").toSorted(), [
    "QADADDY_EMAIL",
    "QADADDY_PASSWORD",
    "QADADDY_ROOM_ID",
  ]);
  assert.doesNotMatch(text, /pw-of-ada/u);
});

test("a test without variables and without a checked call brings all that a picture needs", () => {
  const { text } = visual([open(1), click(2, "Save")]);

  assert.match(
    text,
    /^import \{ test, expect, type Page, type Request \} from '@playwright\/test';$/mu
  );
  assert.match(text, /^ {2}const pictures = watchPictures\(page, \[\]\);$/mu);
  for (const name of [
    "look",
    "cover",
    "coverPage",
    "hideWhatIsNew",
    "watchPictures",
  ]) {
    assert.equal(text.split(`function ${name}(`).length, 2, name);
  }
  assert.ok(isCode(text));
});

const limitOf = (text: string): number =>
  Number(
    /test\.setTimeout\((?<ms>[\d_]+)\)/u.exec(text)?.[1]?.replaceAll("_", "")
  );

test("the test has 15 seconds more for each picture", () => {
  const events = [
    open(1, `${SITE}/a`),
    on("/a", click(2, "B")),
    on("/b", click(4, "C")),
  ];

  assert.equal(
    limitOf(visual(events).text) -
      limitOf(browserTest(recordingOf([], events)).text),
    30_000
  );
});

test("the top of the test says what the pictures can hold", () => {
  const { text } = visual([open(1), click(2, "Save")]);

  assert.match(
    text,
    /^\/\/ .*picture.*personal data/mu,
    "said before the first line of code"
  );
});

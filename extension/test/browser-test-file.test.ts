// What cannot give a browser test, and what the test and a saved file hold of secrets, names and choices.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { addEvents } from "../lib/actions.ts";
import { browserTest, chainOf, fromHar, toHar } from "../lib/recording.ts";
import {
  ID,
  SIGNED_OUT,
  SITE,
  VERSION,
  call,
  click,
  event,
  fill,
  open,
  password,
  recordingOf,
  refresh,
  role,
  room,
} from "./browser-recordings.ts";
import { entriesIn, get, stringOf, there } from "./helpers.ts";

// ---------- B12: what cannot give a test ----------

test("a recording that starts after the sign-in says so, in the test and for the panel", () => {
  const withCookie = call(1.1, "GET", "/api/rooms", {
    headers: { Cookie: "sid=abc123def456" },
  });
  const withToken = call(1.1, "GET", "/api/rooms", {
    headers: { Authorization: "Bearer abc123def456" },
  });
  for (const entry of [withCookie, withToken]) {
    const { text, note } = browserTest(
      recordingOf([entry], [open(1), click(5, "Menu")])
    );

    assert.equal(note, SIGNED_OUT);
    assert.ok(text.includes(`// ${SIGNED_OUT}\n`));
  }
  assert.equal(
    browserTest(
      recordingOf(
        [withCookie],
        [open(0), password(0.5), click(1, "Sign in"), click(5, "Menu")]
      )
    ).note,
    "",
    "the password was typed: Chrome only did not deliver the sign-in"
  );
  assert.equal(
    browserTest(
      recordingOf([call(1.1, "GET", "/api/rooms")], [open(1), click(5, "Menu")])
    ).note,
    ""
  );
});

test("without clicks the output is a comment that says so, and there is nothing to run", () => {
  for (const events of [[], [open(1)]]) {
    const { text, run } = browserTest(recordingOf([refresh(1.1)], events));

    assert.equal(
      text,
      '// No browser test: no clicks were recorded. Tick "Record clicks" and record again.\n'
    );
    assert.equal(run, null);
  }
});

test("a file saved before locators were recorded says so in a comment", () => {
  const { text, run } = browserTest(
    recordingOf(
      [],
      [open(1), click(2, "Menu", { locator: undefined }), click(3, "Add")]
    )
  );

  assert.equal(
    text,
    "// No browser test: 1 of the 2 recorded actions has no locator, which says how to find its element. An older QADaddy saved this file, or the page stopped the recorder. Record it again.\n"
  );
  assert.equal(run, null);
});

test("when several actions have no locator, the comment says how many", () => {
  const { text } = browserTest(
    recordingOf(
      [],
      [
        open(1),
        click(2, "Menu", { locator: undefined }),
        click(3, "Add", { locator: undefined }),
      ]
    )
  );

  assert.match(
    text,
    /^\/\/ No browser test: 2 of the 2 recorded actions have no locator, /u
  );
});

test("a token that an answer of the recording gave is no sign that somebody was signed in before it", () => {
  const token = "tok-99aa88bb77cc";
  const entries = [
    call(1.1, "GET", "/api/guest", { response: { token } }),
    call(1.5, "GET", "/api/rooms", {
      headers: { Authorization: `Bearer ${token}` },
    }),
  ];

  assert.equal(
    browserTest(recordingOf(entries, [open(1), click(5, "Menu")])).note,
    ""
  );
});

// ---------- B9: the file ----------

const SECRET_TEXT = "tok-99aa88bb77cc";
const SESSION = {
  Authorization: `Bearer ${SECRET_TEXT}`,
  Cookie: "sid=0f9e8d7c6b5a",
};
const CHAIN = recordingOf(
  [
    call(3, "POST", "/api/login", {
      body: { email: "ann@example.com", password: "correct-horse-battery" },
      response: { token: SECRET_TEXT },
      responseHeaders: { "Set-Cookie": "sid=0f9e8d7c6b5a; Path=/" },
    }),
    call(9, "POST", "/api/rooms", {
      status: 201,
      headers: SESSION,
      response: room,
    }),
    call(12, "DELETE", `/api/rooms/${ID}`, { headers: SESSION }),
  ],
  [
    open(0, `${SITE}/sign-in`),
    fill(0.5, "Email", "ann@example.com"),
    password(1),
    click(2.9, "Sign in"),
    fill(8, "Name", "Boardroom"),
    click(8.9, "Create room", { locator: { ...role("Create room"), nth: 1 } }),
    click(11.9, "Delete room", { locator: { by: "testid", name: "delete" } }),
    click(13, `Copy ${SECRET_TEXT}`),
    click(14, "correct-horse-battery", {
      locator: { by: "css", name: '[title="correct-horse-battery"]' },
    }),
  ]
);

test("a reopened file gives the same browser test byte for byte, and the locators are in the file", () => {
  for (const redact of [true, false]) {
    const { text } = toHar(CHAIN, { version: VERSION, redact });
    const opened = fromHar(text);

    assert.equal(
      browserTest(opened, { redact }).text,
      browserTest(CHAIN, { redact }).text
    );
    assert.equal(toHar(opened, { version: VERSION, redact }).text, text);
    assert.deepEqual(
      opened.actions.slice(2, 7).map(({ locator }) => locator),
      [
        { by: "label", name: "Password" },
        role("Sign in"),
        role("Name", "textbox"),
        { ...role("Create room"), nth: 1 },
        { by: "testid", name: "delete" },
      ]
    );
  }
});

test("no password, token or cookie is in the test, and with Redact secrets on in no locator of the file either", () => {
  const { text } = browserTest(CHAIN);
  const file = toHar(CHAIN, { version: VERSION }).text;
  for (const secret of ["correct-horse-battery", SECRET_TEXT, "0f9e8d7c6b5a"]) {
    assert.equal(text.includes(secret), false, secret);
    assert.equal(file.includes(secret), false, secret);
  }
  assert.match(
    text,
    /const QADADDY_PASSWORD = process\.env\.QADADDY_PASSWORD \?\? missing\("QADADDY_PASSWORD"\);/u
  );
  assert.match(
    text,
    /const QADADDY_EMAIL = process\.env\.QADADDY_EMAIL \?\? "ann@example\.com";/u
  );
  // With the secrets kept, as for a file that holds them, the test types the password that the sign-in sent, unless one is set.
  assert.match(
    browserTest(CHAIN, { redact: false }).text,
    /const QADADDY_PASSWORD = process\.env\.QADADDY_PASSWORD \?\? "correct-horse-battery";/u
  );
});

test("a locator that is not one is dropped, from the page and from a file, and the action stays", () => {
  const bad = [
    null,
    "x",
    {},
    { by: "xpath", name: "//a" },
    { by: "text", name: "" },
    { by: "text", name: 5 },
    { by: "role", name: "Add" },
    { by: "role", role: 'a");process.exit(', name: "x" },
    { by: "text", name: "x", nth: -1 },
    { by: "text", name: "x", nth: "0);x(" },
  ];
  for (const locator of bad) {
    const { actions } = fromHar(
      toHar(recordingOf([], [open(1), click(2, "Add", { locator })]), {
        version: VERSION,
      }).text
    );

    assert.deepEqual(
      [actions.length, get(actions, 1, "locator")],
      [2, undefined],
      JSON.stringify(locator)
    );
  }
  const [action] = fromHar(
    toHar(
      recordingOf(
        [],
        [click(2, "Add", { locator: { ...role("Add"), typed: "secret" } })]
      ),
      { version: VERSION }
    ).text
  ).actions;
  assert.deepEqual(there(action, "the action").locator, role("Add"));
});

const select = (values: unknown) =>
  event("select", 13, {
    element: { tag: "select", name: "Days" },
    value: "x",
    locator: role("Days", "listbox"),
    values,
  });

const saved = (values: unknown) =>
  fromHar(
    toHar(
      { ...CHAIN, actions: addEvents(CHAIN.actions, [select(values)]) },
      { version: VERSION }
    ).text
  ).actions.find(({ kind }) => kind === "select");

test("the choices of a list that takes several are saved one by one, without the secrets in them", () => {
  assert.deepEqual(get(saved(["Mon, early", "Tue"]), "values"), [
    "Mon, early",
    "Tue",
  ]);
  assert.doesNotMatch(
    stringOf(get(saved([`Key ${SECRET_TEXT}`]), "values", 0), "the value"),
    /99aa88/u
  );
  for (const values of ["Mon", [5], {}]) {
    assert.equal(
      Object.hasOwn(saved(values) ?? {}, "values"),
      false,
      JSON.stringify(values)
    );
  }
});

test("hostile names stay inside their quotes", () => {
  const hostile = `'"\`\${process.exit(7)}\\ \n */ // é`;
  const { text } = browserTest(
    recordingOf(
      [],
      [
        open(1, `${SITE}/\`\${x}?a=\${process.exit(7)}#\`\${process.exit(7)}`),
        click(2, hostile, { locator: { by: "text", name: hostile } }),
        fill(3, "Name", hostile),
      ]
    )
  );

  assert.ok(
    text.includes(`page.getByText(${JSON.stringify(hostile)}, { exact: true })`)
  );
  assert.doesNotMatch(
    text.replaceAll(/"(?:[^"\\\n]|\\.)*"/gu, '""').replaceAll("\\$", ""),
    /\$\{process/u
  );
});

// ---------- what was there before ----------

test("a recording without actions gives a browser test that says why there is none", () => {
  const name = "demo-csrf-chain.har.json";
  const recording = recordingOf(
    entriesIn(
      readFileSync(new URL(`fixtures/${name}`, import.meta.url), "utf-8"),
      name
    ),
    []
  );

  assert.ok(chainOf(recording).steps.length > 5);
  assert.match(
    browserTest(recording).text,
    /^\/\/ No browser test: no clicks were recorded/u
  );
});

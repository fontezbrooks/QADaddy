// The clicks test of a file that holds its secrets types the recorded password, as the API scripts send it: the recorded value is the
// default of QADADDY_PASSWORD, and a QADADDY_PASSWORD that is set wins. A file that an older version cleaned still asks for it.
// The panel passes `redact: recording.isCleaned`, as the command line does. All values are made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import { browserTest, fromHar, toHar } from "../lib/recording.ts";
import {
  SITE,
  VERSION,
  call,
  click,
  event,
  fill,
  open,
  password,
  recordingOf,
} from "./browser-recordings.ts";
import { there } from "./helpers.ts";

const SENT = "made-up-sent-pass";
// quotes, a backtick, ${, line ends and U+2028: it must stay one string in the test
const TYPED = `typed"'\`\${process.exit(1)}\n\r\u2028end`;
const NAME = "QADADDY_PASSWORD";

/** The sign-in sends the password that was typed into the password field, whose action holds no value. */
const SENT_IN_CALL = recordingOf(
  [
    call(1, "POST", "/api/login", {
      body: { email: "ann@example.com", password: SENT },
      responseHeaders: { "Set-Cookie": "sid=made-up-sid; Path=/" },
    }),
  ],
  [
    open(0, `${SITE}/sign-in`),
    fill(0.2, "Email", "ann@example.com"),
    password(0.5),
    click(0.9, "Sign in"),
  ]
);

/** A password that was typed and never sent in a recorded call: the page may have sent it with a full page load. */
const TYPED_ONLY = recordingOf(
  [call(3, "GET", "/api/rooms")],
  [
    open(0, `${SITE}/sign-in`),
    event("fill", 0.5, {
      element: { tag: "input", name: "Password" },
      ref: "field:Password",
      field: "password",
      isPassword: true,
      value: TYPED,
      locator: { by: "label", name: "Password" },
    }),
    click(1, "Sign in"),
  ]
);

/** The line of the test that gives QADADDY_PASSWORD its value. */
const passwordLine = (text: string): string =>
  there(
    text.split("\n").find((line) => line.trim().startsWith(`const ${NAME} =`)),
    "the line of QADADDY_PASSWORD"
  );

/** What QADADDY_PASSWORD holds when the test runs with `env`: the line of the test itself, run. */
const valueWith = (text: string, env: Record<string, string>): unknown =>
  // oxlint-disable-next-line no-new-func -- runs the generated line, not a copy of it
  new Function("process", `${passwordLine(text)}\nreturn ${NAME};`)({ env });

test("the clicks test of a file with its secrets has the password of the recorded sign-in as default, and names no variable to set", () => {
  const { text, needed, run } = browserTest(SENT_IN_CALL, { redact: false });

  assert.equal(valueWith(text, {}), SENT);
  assert.doesNotMatch(text, /missing\(/u);
  assert.deepEqual(needed, []);
  assert.equal(run?.command, "npx playwright test clicks.spec.ts");
});

test("a QADADDY_PASSWORD that is set wins over the recorded one", () => {
  const { text } = browserTest(SENT_IN_CALL, { redact: false });

  assert.equal(
    valueWith(text, { [NAME]: "wrong-made-up-value" }),
    "wrong-made-up-value"
  );
});

test("a password typed but never sent in a recorded call is typed with its recorded value, as one string", () => {
  const { text, needed } = browserTest(TYPED_ONLY, { redact: false });

  assert.equal(valueWith(text, {}), TYPED);
  assert.deepEqual(needed, []);
  // only in the line of its variable: no comment, title or step holds it
  assert.equal(text.split(JSON.stringify(TYPED)).length, 2);
  assert.ok(!text.includes(TYPED));
});

test("with secrets redacted, and for a file that an older version cleaned, the test still asks for the password and names it", () => {
  const cleaned = fromHar(
    toHar(SENT_IN_CALL, { version: VERSION, redact: true }).text
  );
  assert.equal(cleaned.isCleaned, true);

  for (const made of [
    browserTest(SENT_IN_CALL),
    browserTest(TYPED_ONLY),
    browserTest(cleaned, { redact: cleaned.isCleaned }),
  ]) {
    assert.match(
      passwordLine(made.text),
      /\?\? missing\("QADADDY_PASSWORD"\);$/u
    );
    assert.deepEqual(made.needed, [NAME]);
    assert.match(String(made.run?.command), /^QADADDY_PASSWORD='\.\.\.' /u);
    assert.ok(!made.text.includes(SENT));
    assert.ok(!made.text.includes(JSON.stringify(TYPED)));
  }
});

test("a picture still covers the password that the test types", () => {
  const { text } = browserTest(TYPED_ONLY, { redact: false, isVisual: true });

  assert.match(text, /watchPictures\(page, \[QADADDY_PASSWORD\]\)/u);
});

test("a password whose value no recorded call and no action holds is still asked for, not typed empty", () => {
  const unknown = recordingOf(
    [call(3, "GET", "/api/rooms")],
    [open(0, `${SITE}/sign-in`), password(0.5), click(1, "Sign in")]
  );

  const { text, needed } = browserTest(unknown, { redact: false });

  assert.match(passwordLine(text), /\?\? missing\("QADADDY_PASSWORD"\);$/u);
  assert.deepEqual(needed, [NAME]);
});

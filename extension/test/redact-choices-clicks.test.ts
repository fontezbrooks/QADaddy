// What a recorded click says of its element next to its words: the variable of a typed secret, the tag, a selector and the attribute that
// holds the id of a row. A page can make each of them from a token.

import assert from "node:assert/strict";
import { test } from "node:test";

import { addEvents } from "../lib/actions.ts";
import { buildPlan } from "../lib/codegen.ts";
import { browserTest, chainOf, fromHar } from "../lib/recording.ts";
import type { Entry, Recording } from "../lib/types.ts";
import {
  click,
  fill,
  open,
  password,
  recordingOf,
  save,
} from "./action-events.ts";
import { harEntry, itemAt } from "./helpers.ts";
import { API } from "./redact-shared.ts";

const TOKEN = "MarkerAbcDefgh1234";
const DIGITS = "471147471147";
const ROOM = "made-up-room-1a2b3c";
// As a variable has them: the words of the token in capital letters.
const IN_CAPITALS = /marker_?abc_?defgh1234|471147/iu;

const signIn = (secret: string): Entry =>
  harEntry({
    url: `${API}/me`,
    headers: { Authorization: `Bearer ${secret}` },
    response: { id: ROOM },
  });
const opened = (recording: Recording): Recording =>
  fromHar(save(recording).text);
const withClicks = (entries: Entry[], ...events: unknown[]): Recording =>
  recordingOf(entries, { actions: addEvents([], [open(0), ...events]) });
/** The names of the variables that the calls of a recording read, without that of the sign-in. */
const variablesOf = (recording: Recording): string[] => {
  const { steps, activeLinks } = chainOf(recording);
  return buildPlan(steps, activeLinks, true)
    .secrets.map(({ name }) => name)
    .filter((name) => name !== "QADADDY_AUTHORIZATION");
};
const typedIn = (recording: Recording): unknown =>
  itemAt(recording.actions, 1).secret;

// ---------- the variable of a typed secret ----------

for (const [what, secret, field] of [
  ["a token", TOKEN, `password_${TOKEN}`],
  ["a token of digits", DIGITS, `password_${DIGITS}`],
] as const) {
  test(`${what} in the name of a password field is not in the variable of a saved click, which is the one that the call of the file has`, () => {
    const recording = withClicks(
      [
        signIn(secret),
        harEntry({
          method: "POST",
          url: `${API}/login`,
          body: { [field]: "made-up-pass-1" },
          second: 3,
        }),
      ],
      fill(1, "Password", "made-up-pass-1", {
        field,
        isPassword: true,
        locator: { by: "label", name: "Password" },
      })
    );
    assert.match(variablesOf(recording).join(","), IN_CAPITALS);

    const again = opened(recording);

    assert.doesNotMatch(save(recording).text, IN_CAPITALS);
    assert.deepEqual([typedIn(again)], variablesOf(again));
    const { text, needed } = browserTest(recording);
    assert.deepEqual(needed, variablesOf(again));
    assert.equal(text, browserTest(again).text);
  });
}

test("a secret in the variable of a click is replaced too when no call was recorded for it, and when the file had its secrets until now", () => {
  for (const [secret, field] of [
    [TOKEN, `password_${TOKEN}`],
    [DIGITS, DIGITS],
    ["471147", "471147"],
  ] as const) {
    const recording = withClicks([signIn(secret)], password(1, field));
    const kept = fromHar(save(recording, { redact: false }).text);
    assert.match(String(typedIn(kept)), IN_CAPITALS);

    for (const one of [recording, kept]) {
      assert.doesNotMatch(save(one).text, IN_CAPITALS);
      assert.match(String(typedIn(opened(one))), /^QADADDY_[A-Z0-9_]+$/u);
    }
  }
});

test("the variable of a click without a secret in its name stays, also one that looks a little like a secret", () => {
  for (const [field, name] of [
    ["password", "QADADDY_PASSWORD"],
    ["user[newPassword]", "QADADDY_NEW_PASSWORD"],
    ["marker_password", "QADADDY_MARKER_PASSWORD"],
    ["471148", "QADADDY_SECRET_471148"],
  ] as const) {
    const again = opened(
      withClicks([signIn(TOKEN), signIn("471147")], password(1, field))
    );

    assert.equal(typedIn(again), name);
  }
});

const typed = (value: string, field: string) =>
  fill(1, "Password", value, { field, isPassword: true });
const sent = (value: string, field: string): Entry =>
  harEntry({
    method: "POST",
    url: `${API}/login`,
    body: { [field]: value },
    second: 3,
  });

test("a password that is written as its field, but for the letter case, does not change the variable", () => {
  for (const [recording, name] of [
    [withClicks([], typed("Pass4word7", "pass4word7")), "QADADDY_PASS4WORD7"],
    [
      withClicks(
        [sent("Password1", "password1")],
        typed("Password1", "password1")
      ),
      "QADADDY_PASSWORD1",
    ],
    [
      withClicks(
        [sent("Password1234", "password1234")],
        typed("Password1234", "password1234")
      ),
      "QADADDY_PASSWORD1234",
    ],
  ] as const) {
    assert.equal(typedIn(opened(recording)), name);
  }
});

test("a password that overlaps what stands in front of each variable keeps the click", () => {
  for (const [value, field, name] of [
    ["QADADDY_PASSWORD", "password", /^QADADDY_PASSWORD$/u],
    ["my-qadaddy-password", "password", /^QADADDY_PASSWORD$/u],
    ["QADADDY_SECRET_", "4711", /^QADADDY_SECRET_4711$/u],
    ["secret-marker-4711", "secret-marker-4711", /^QADADDY_\w*REDACTED_1$/u],
    ["secret-marker-4711", "secret-marker-4711-b", /^QADADDY_\w+_B$/u],
  ] as const) {
    const recording = withClicks([], typed(value, field));
    const { text } = save(recording);

    assert.equal(fromHar(text).actions.length, 2, value);
    assert.match(String(typedIn(fromHar(text))), name);
    assert.doesNotMatch(text, /marker/iu);
  }
});

// ---------- the element and its row ----------

for (const [what, secret] of [
  ["a token", TOKEN],
  ["a token of digits", DIGITS],
] as const) {
  test(`${what} in a tag, a selector and the attribute of a row is not in a saved file, also in the small letters of HTML`, () => {
    const small = secret.toLowerCase();
    const recording = withClicks(
      [signIn(secret)],
      click(1, "", {
        element: { tag: `x-${small}`, name: "" },
        locator: { by: "css", name: `x-${small} > button` },
        ways: [
          {
            rows: [{ kind: "li", in: `data-${small}`, id: ROOM }],
            locator: { by: "css", name: `x-${small}` },
          },
        ],
      })
    );

    const again = opened(recording);

    assert.ok(!save(recording).text.toLowerCase().includes(small));
    const { row, locator } = itemAt(again.actions, 1);
    assert.ok(row, "the row is still one that can be read");
    assert.ok(locator);
    const { text } = browserTest(recording);
    assert.match(text, /\[data-\S*(?:redacted|9000000)/u);
    assert.equal(text, browserTest(again).text);
  });
}

test("the attribute of a row is still one that can be read, whatever the stand-in of the secret looks like", () => {
  const secret = "marker-secret-words";
  const recording = withClicks(
    [signIn(secret)],
    click(1, "Delete", {
      ways: [{ rows: [{ kind: "li", in: `data-${secret}`, id: ROOM }] }],
    })
  );

  assert.ok(!save(recording).text.includes(secret));
  assert.ok(itemAt(opened(recording).actions, 1).row);
});

test("a selector without a found secret keeps its letter case", () => {
  const name = 'x-room > [data-test="AddRoom"]';
  const recording = withClicks(
    [signIn(TOKEN)],
    click(1, "Add", { locator: { by: "css", name } })
  );

  assert.deepEqual(itemAt(opened(recording).actions, 1).locator, {
    by: "css",
    name,
  });
});

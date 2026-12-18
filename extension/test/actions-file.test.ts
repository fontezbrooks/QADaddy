// The recorded actions in a saved file: what it holds, what is dropped when it is opened, and that no secret is in it.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  actionNote,
  actionText,
  addEvents,
  withVariables,
} from "../lib/actions.ts";
import { generateBash, generateTypeScript } from "../lib/codegen.ts";
import {
  GENERATORS,
  browserTest,
  chainOf,
  fileName,
  fromHar,
} from "../lib/recording.ts";
import type { Entry, Recording } from "../lib/types.ts";
import {
  SITE,
  API,
  at,
  event,
  open,
  click,
  fill,
  password,
  kinds,
  recordingOf,
  save,
  savedActions,
} from "./action-events.ts";
import {
  entriesIn,
  get,
  harEntry,
  itemAt,
  jwt,
  omitted,
  parse,
  recordOf,
  there,
} from "./helpers.ts";

const PASSWORD = "demo-password";
const read = (file: string): string =>
  readFileSync(new URL(file, import.meta.url), "utf-8");
const HASHES = recordOf(
  parse(read("./script-hashes.json")),
  "the recorded hashes"
);
const fixtureEntries = (name: string): Entry[] =>
  entriesIn(read(`./fixtures/${name}`), name);

// ---------- B9: the actions in the file ----------

const CHAIN = addEvents(
  [],
  [
    open(0, `${SITE}/sign-in`),
    password(1),
    click(2, "Sign in"),
    fill(3, "Name", "Lobby clock"),
    event("select", 4, {
      element: { tag: "select", name: "Type" },
      ref: "s",
      field: "type",
      value: "Clock",
    }),
    event("check", 5, {
      element: { tag: "input", name: "Use this key" },
      ref: "c",
      field: "",
    }),
    click(6, "", { element: { tag: "my-box", name: "" }, isHost: true }),
    event("frame", 7, { element: { tag: "iframe", name: "Map" }, ref: "f" }),
    open(8, "https://pay.test/", { isBack: true }),
  ]
);
const CSRF = fixtureEntries("demo-csrf-chain.har.json");

test("actions are saved field by field and come back, and the file is the same when it is saved again", () => {
  for (const redact of [true, false]) {
    const recording = recordingOf(CSRF, { actions: CHAIN });
    const { text } = save(recording, { redact });
    const opened = fromHar(text);

    assert.equal(opened.actions.length, CHAIN.length);
    assert.deepEqual(opened.actions.slice(0, 3), [
      { at: at(0), page: `${SITE}/sign-in`, kind: "open" },
      {
        at: at(1),
        page: `${SITE}/`,
        kind: "fill",
        element: { tag: "input", name: "Password" },
        secret: "QADADDY_PASSWORD",
      },
      {
        at: at(2),
        page: `${SITE}/`,
        kind: "click",
        element: { tag: "button", name: "Sign in" },
      },
    ]);
    const { steps, activeLinks } = chainOf(recording);
    assert.deepEqual(
      opened.actions.map(actionText),
      withVariables(CHAIN, steps, activeLinks).map(actionText)
    );
    assert.deepEqual(
      opened.actions.map((_, index) => actionNote(opened.actions, index)),
      CHAIN.map((_, index) => actionNote(CHAIN, index))
    );
    assert.equal(save(opened, { redact }).text, text);
  }
});

test("a recording without actions gives the file it gave before, and such a file opens", () => {
  const { text } = save(recordingOf(CSRF));

  assert.equal(
    Object.hasOwn(
      recordOf(get(parse(text), "log", "_QADaddy"), "the field of QADaddy"),
      "actions"
    ),
    false
  );
  assert.deepEqual(fromHar(text).actions, []);
  assert.equal(
    save(omitted(recordingOf(CSRF), "refusals", "actions")).text,
    text
  );
});

test("a recording of clicks without a call can be saved too, under the address of its page", () => {
  const recording = recordingOf([], {
    actions: addEvents([], [open(1), click(2, "Menu")]),
  });

  assert.equal(fileName(recording), "localhost-3000.har.json");
  assert.equal(
    fileName(
      recordingOf([], { actions: addEvents([], [open(1, "about:blank")]) })
    ),
    "recording.har.json"
  );
  assert.deepEqual(kinds(fromHar(save(recording).text).actions), [
    "open",
    "click",
  ]);
});

test("an action that is not one is left out, and the file still opens", () => {
  const good = {
    at: at(1),
    page: `${SITE}/`,
    kind: "click",
    element: { tag: "button", name: "Add" },
  };
  const bad = [
    null,
    "click",
    { kind: "click" },
    { ...good, kind: "hover" },
    { ...good, at: "soon" },
    { ...good, page: 5 },
    { ...good, element: undefined },
    { ...good, element: { tag: "a" } },
    { ...good, kind: "fill" },
    { ...good, kind: "fill", secret: "X; process.exit()" },
    { ...good, kind: "select", value: 5 },
  ];
  const openWith = (actions: unknown) =>
    fromHar(
      JSON.stringify({
        log: { entries: CSRF, _QADaddy: { version: 1, actions } },
      })
    ).actions;

  assert.deepEqual(openWith([...bad, { ...good, more: "x" }]), [good]);
  assert.deepEqual(openWith("x"), []);
});

// What a file can hold and neither the recorder nor Save writes. The other actions of the file stay.
const ODD_IN_FILE: Record<string, Record<string, unknown>> = {
  "an action whose page is no address": { page: "rooms" },
  "an opening whose page is no address": { kind: "open", page: "http://" },
  "an action whose secret is an object without a text form": {
    kind: "fill",
    secret: { toString: 1, valueOf: 1 },
  },
  "an action whose secret is a list": { kind: "fill", secret: ["PASSWORD"] },
  "a choice that has a secret and no value": {
    kind: "select",
    secret: "PASSWORD",
  },
};
for (const [what, odd] of Object.entries(ODD_IN_FILE)) {
  test(`${what} is left out, and the file opens and gives its browser test`, () => {
    const good = [
      { at: at(1), page: `${SITE}/`, kind: "open" },
      {
        at: at(3),
        page: `${SITE}/`,
        kind: "click",
        element: { tag: "button", name: "Add" },
        locator: { by: "text", name: "Add" },
      },
    ];
    const bad = { ...good[1], at: at(2), ...odd };
    const opened = (actions: unknown[]) =>
      fromHar(
        JSON.stringify({
          log: { entries: CSRF, _QADaddy: { version: 1, actions } },
        })
      );

    const recording = opened([good[0], bad, good[1]]);

    assert.deepEqual(recording.actions, good);
    assert.equal(browserTest(recording).text, browserTest(opened(good)).text);
    assert.match(browserTest(recording).text, /repeats the recorded clicks/u);
  });
}

test("an element that a file gives to an opening stays in the file", () => {
  const actions = [
    {
      at: at(1),
      page: `${SITE}/`,
      kind: "open",
      element: { tag: "a", name: "Rooms" },
    },
  ];

  assert.deepEqual(
    fromHar(
      JSON.stringify({
        log: { entries: CSRF, _QADaddy: { version: 1, actions } },
      })
    ).actions,
    actions
  );
});

test("a typed secret without a value, and a choice with a value and a secret, stay when a file is opened", () => {
  const element = { tag: "input", name: "N" };
  const actionsWith = (secret: string) => [
    { at: at(1), page: `${SITE}/`, kind: "fill", element, secret },
    {
      at: at(2),
      page: `${SITE}/`,
      kind: "select",
      element,
      value: "a",
      secret,
    },
  ];

  const { actions } = fromHar(
    JSON.stringify({
      log: {
        entries: CSRF,
        _QADaddy: { version: 1, actions: actionsWith("PASSWORD") },
      },
    })
  );

  assert.deepEqual(actions, actionsWith("QADADDY_PASSWORD"));
});

// ---------- B4: the saved file ----------

test("with Redact secrets on, no secret is in the saved actions: typed, in an address, or in the text of a button", () => {
  const token = jwt({ sub: "ann" });
  const entries = [
    harEntry({
      method: "POST",
      url: `${API}/login`,
      body: { password: "correct-horse-battery" },
      response: { token: "tok-99aa88bb77cc" },
      second: 3,
    }),
    harEntry({
      url: `${API}/me`,
      headers: { Authorization: "Bearer tok-99aa88bb77cc" },
      second: 4,
    }),
  ];
  const actions = addEvents(
    [],
    [
      open(0, `${SITE}/reset?token=reset-12ab34cd&tab=2#access_token=${token}`),
      fill(1, "Note", "my tok-99aa88bb77cc here"),
      click(2, "Copy tok-99aa88bb77cc"),
      click(2.5, "Password: correct-horse-battery"),
    ]
  );
  const recording = recordingOf(entries, { actions });
  const { text, removed } = save(recording);

  for (const secret of [
    "reset-12ab34cd",
    token,
    "tok-99aa88bb77cc",
    "correct-horse-battery",
  ]) {
    assert.equal(text.includes(secret), false, secret);
  }
  assert.equal(removed, 4);
  const [opened, note] = fromHar(text).actions;
  assert.match(
    there(opened, "the opening").page,
    /^http:\/\/localhost:3000\/reset\?token=[^&]+&tab=2#access_token=/u
  );
  const standIn = there(
    there(itemAt(fromHar(text).entries, 1).request.headers, "its headers").find(
      ({ name }) => name === "Authorization"
    ),
    "its Authorization header"
  ).value.replace("Bearer ", "");
  assert.equal(
    there(note, "the note").value,
    `my ${standIn} here`,
    "one secret has one stand-in in the whole file"
  );

  assert.match(
    save(recording, { redact: false }).text,
    /my tok-99aa88bb77cc here/u
  );
});

test("a secret that was only typed, and sent by no request in the list, is taken out wherever the actions repeat it", () => {
  const actions = addEvents(
    [],
    [
      fill(1, "Token", "private-api-key-82ab56cd", { field: "apiToken" }),
      click(2, "Copy private-api-key-82ab56cd"),
      fill(3, "Note", "use private-api-key-82ab56cd"),
      open(20, `${SITE}/keys/private-api-key-82ab56cd`),
      fill(21, "Address", "ann@example.com", { ref: "a" }),
    ]
  );
  const { text, removed } = save(recordingOf([], { actions }));

  assert.doesNotMatch(text, /82ab56cd/u);
  assert.equal(removed, 1);
  assert.match(text, /ann@example\.com/u, "what is no secret stays");
  assert.match(
    save(recordingOf([], { actions }), { redact: false }).text,
    /Copy private-api-key-82ab56cd/u
  );
});

test("the address of a sign-in is a variable, not a secret: it stays elsewhere in the file", () => {
  const entries = [
    harEntry({
      method: "POST",
      url: `${API}/login`,
      body: { email: "ann@example.com", password: "hunter22" },
      second: 9,
    }),
  ];
  const { text } = save(
    recordingOf(entries, {
      actions: addEvents(
        [],
        [
          fill(1, "Email", "ann@example.com"),
          click(2, "Signed in as ann@example.com"),
        ]
      ),
    })
  );

  assert.match(text, /"secret": "EMAIL"/u);
  assert.match(text, /Signed in as ann@example\.com/u);
});

test("the password of the recording is not in the actions of a file, with the secrets kept too", () => {
  for (const redact of [true, false]) {
    assert.doesNotMatch(
      JSON.stringify(
        savedActions(recordingOf(CSRF, { actions: CHAIN }), { redact })
      ),
      new RegExp(PASSWORD, "u")
    );
  }
});

// ---------- B11: the three scripts do not change ----------

for (const [fixture, hashes] of Object.entries(HASHES)) {
  test(`${fixture}: the three scripts are the same byte for byte with and without actions, also after saving`, () => {
    const entries = fixtureEntries(fixture);
    const [without, withActions] = [
      recordingOf(entries),
      recordingOf(entries, { actions: CHAIN }),
    ];
    const scripts = (
      recording: Recording,
      options?: { redact?: boolean }
    ): string[] =>
      Object.values(GENERATORS).map((generate) =>
        generate(
          chainOf(recording).steps,
          chainOf(recording).activeLinks,
          options
        )
      );
    const sha256 = (text: string): string =>
      createHash("sha256").update(text).digest("hex");

    for (const redact of [true, false]) {
      assert.deepEqual(
        scripts(withActions, { redact }),
        scripts(without, { redact })
      );
    }
    assert.deepEqual(
      scripts(fromHar(save(withActions).text)),
      scripts(without)
    );
    const { steps, links } = chainOf(withActions);
    assert.equal(
      sha256(generateTypeScript(steps, links)),
      get(hashes, "typescript", "redacted")
    );
    assert.equal(
      sha256(generateBash(steps, links, { redact: false })),
      get(hashes, "bash", "kept")
    );
    assert.equal(save(withActions).isSameScript, true);
  });
}

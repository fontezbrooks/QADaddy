// What a page can send as an event. An event is only as good as the page it comes from, so each one is checked.

import assert from "node:assert/strict";
import { test } from "node:test";

import ts from "typescript";

import {
  actionNote,
  actionText,
  addEvents,
  withVariables,
} from "../lib/actions.ts";
import { browserTest, fileName } from "../lib/recording.ts";
import type { Entry } from "../lib/types.ts";
import {
  SITE,
  API,
  at,
  event,
  open,
  click,
  fill,
  password,
  recordingOf,
  savedActions,
  named,
} from "./action-events.ts";
import { harEntry, itemAt, there } from "./helpers.ts";

// ---------- what a page can send: an event is only as good as the page it comes from ----------

// Ends a string, a template literal and a comment, also with the line breaks that are none to everybody.
const ODD_TEXT = `leaked"'\`\${leaked()}\\\n\r  leaked(); */ leaked();`;
const NO_TEXT: unknown[] = [
  5,
  true,
  null,
  {},
  [null],
  { toString: 1, valueOf: 1 },
];
const ANSWERED = harEntry({
  url: `${API}/rooms`,
  response: { id: "room-4f9a2c7e11" },
  second: 0,
});
const SIGN_IN = harEntry({
  method: "POST",
  url: `${API}/login`,
  body: { password: "correct-horse-battery" },
  second: 9,
});
const located = { locator: { by: "role", role: "button", name: "Add" } };
const typedIn = { locator: { by: "label", name: "Name" } };

/** What becomes of the events of a page: the list as the panel shows it, the saved actions and the browser test. */
const madeOf = (events: unknown[], entries: Entry[] = [ANSWERED, SIGN_IN]) => {
  const actions = addEvents([], events);
  const recording = recordingOf(entries, { actions });
  const { text, run } = browserTest(recording);
  return {
    words: named(actions, entries).map(
      (action, index, all) => `${actionText(action)}${actionNote(all, index)}`
    ),
    name: fileName(recording),
    saved: savedActions(recording),
    text,
    run,
  };
};

const SECRETS = [
  "QADADDY_PASSWORD",
  "QADADDY_EMAIL_2",
  "",
  ODD_TEXT,
  ...NO_TEXT,
];

test("an event with a secret is refused, whatever the secret is: the recorder never sends one", () => {
  const events = [
    open(1),
    ...SECRETS.flatMap((secret) => [
      click(2, "Bad", { secret }),
      fill(3, "Bad", "x", { secret }),
      open(60, `${SITE}/bad`, { secret }),
    ]),
    click(4, "Add"),
  ];

  assert.deepEqual(addEvents([], events).map(actionText), [
    `Open ${SITE}/`,
    'Click "Add"',
  ]);
});

test("no text of an event with a secret is in the browser test or in the command that runs it", () => {
  const bad = fill(2, "Name", undefined, { ...typedIn, secret: ODD_TEXT });

  const { text, run } = madeOf([open(1), bad, click(4, "Add", located)]);

  assert.doesNotMatch(text, /leaked/u);
  assert.doesNotMatch(there(run, "how to run it").command, /leaked/u);
  assert.equal(text, madeOf([open(1), click(4, "Add", located)]).text);
});

for (const part of ["dialogs", "ways"]) {
  for (const value of [
    "ab",
    ODD_TEXT,
    { length: 1 },
    ...NO_TEXT,
    [5, "a", {}],
  ]) {
    test(`an event whose ${part} are ${JSON.stringify(value).slice(0, 12)} is an action without them, and the list, Save and the browser test go on`, () => {
      const asked = {
        kind: "dialog",
        type: "confirm",
        isAccepted: true,
        at: at(5),
      };
      const good = madeOf([open(1), click(4, "Add", located), asked]);

      assert.deepEqual(
        madeOf([
          open(1),
          click(4, "Add", { ...located, [part]: value }),
          asked,
        ]),
        good
      );
      assert.deepEqual(
        madeOf([open(1), click(4, "Add", { ...located, [part]: value })]),
        madeOf([open(1), click(4, "Add", located)])
      );
    });
  }
}

test("an event of a page that has no address is refused, and Save and the browser test go on", () => {
  const good = [open(1), click(4, "Add", located)];
  const bad = ["", "rooms", "http://", ODD_TEXT].flatMap((page) => [
    open(0, page),
    click(2, "Bad", { ...located, page }),
  ]);

  assert.deepEqual(madeOf([...bad, ...good]), madeOf(good));
  assert.deepEqual(
    madeOf([...bad, ...good], []),
    madeOf(good, []),
    "without a call the file has its name from the page"
  );
});

test("a method is text in the browser test: in what a step waits for, and in the comment on a call that is not checked", () => {
  const method = `GET\`\${leaked()}\`\nLEAKED()`;
  const entries = [
    harEntry({ method, url: `${SITE}/api/rooms`, second: 2 }),
    harEntry({ method, url: `${SITE}/api/late`, second: 20 }),
  ];

  const { text } = browserTest(
    recordingOf(entries, {
      actions: addEvents([], [open(1), click(2, "Add", located)]),
    })
  );

  assert.ok(
    text.includes(
      `answersTo(calls, [\`GET\\\`\\\${LEAKED()}\\\`\nLEAKED() \${BASE_URL}/api/rooms\`]`
    ),
    text
  );
  assert.match(
    text,
    /\/\/ Not checked: GET`\$\{LEAKED\(\)\}` LEAKED\(\) \/api\/late\. /u
  );
});

test("a password field whose name is no text gives the variable of a field without a name", () => {
  for (const field of NO_TEXT) {
    assert.equal(
      itemAt(withVariables(addEvents([], [password(1, field)]), [], []), 0)
        .secret,
      "QADADDY_PASSWORD",
      JSON.stringify(field)
    );
  }
});

test("an opened page has no element, so one that is no element is not saved", () => {
  const good = [open(1), click(4, "Add", located)];

  for (const element of [
    ...NO_TEXT,
    ...NO_TEXT.flatMap((value) => [
      { tag: "a", name: value },
      { tag: value, name: "x" },
    ]),
  ]) {
    assert.deepEqual(
      madeOf([open(1, undefined, { element }), click(4, "Add", located)]),
      madeOf(good),
      JSON.stringify(element)
    );
  }
});

/** The names that stand in a script as code, not in a string or a comment. Fails when it is no TypeScript. */
const codeOf = (script: string): string => {
  const { diagnostics } = ts.transpileModule(script, {
    reportDiagnostics: true,
    compilerOptions: { target: ts.ScriptTarget.Latest },
  });
  assert.deepEqual(
    there(diagnostics, "the diagnostics").map(({ messageText }) => messageText),
    [],
    "the script can be read"
  );
  const names = (node: ts.Node): string[] => [
    ...(ts.isIdentifier(node) ? [node.text] : []),
    ...node.getChildren().flatMap(names),
  ];
  return names(
    ts.createSourceFile("clicks.spec.ts", script, ts.ScriptTarget.Latest, true)
  ).join(" ");
};

const WITH_TEXT: Record<string, unknown[]> = {
  "the address of a page": [
    open(1, `${SITE}/${ODD_TEXT}?a=${ODD_TEXT}#${ODD_TEXT}`),
  ],
  "the tag of an element": [
    click(2, "", { ...located, element: { tag: ODD_TEXT, name: "" } }),
  ],
  "the name of an element": [click(2, ODD_TEXT, located)],
  "the name of a frame": [
    event("frame", 2, { element: { tag: "iframe", name: ODD_TEXT } }),
  ],
  "the tag of a frame": [
    event("frame", 2, { element: { tag: ODD_TEXT, name: "" } }),
  ],
  "typed text": [fill(2, "Name", ODD_TEXT, typedIn)],
  "the name of a password field": [
    event("fill", 2, {
      element: { tag: "input", name: "P" },
      field: `x${ODD_TEXT}`,
      isPassword: true,
      ...typedIn,
    }),
  ],
  "the name of a field": [
    fill(2, "Name", "x", { ...typedIn, field: ODD_TEXT }),
  ],
  "a chosen value": [
    event("select", 2, {
      element: { tag: "select", name: "S" },
      value: ODD_TEXT,
      ...typedIn,
    }),
  ],
  "a list of chosen values": [
    event("select", 2, {
      element: { tag: "select", name: "S" },
      value: "a",
      values: [ODD_TEXT, "b"],
      ...typedIn,
    }),
  ],
  ...Object.fromEntries(
    ["testid", "role", "label", "placeholder", "text", "css"].map((by) => [
      `the name in a locator by ${by}`,
      [
        click(2, "A", {
          locator: {
            by,
            name: ODD_TEXT,
            ...(by === "role" ? { role: "button" } : {}),
          },
        }),
      ],
    ])
  ),
  "the role in a locator": [
    click(2, "A", { locator: { by: "role", role: ODD_TEXT, name: "A" } }),
  ],
  "the numbers of a locator": [
    click(2, "A", {
      locator: { ...located.locator, nth: ODD_TEXT, of: ODD_TEXT },
    }),
  ],
  ...Object.fromEntries(
    ["kind", "in", "id", "isOwn", "isShown"].map((key) => [
      `"${key}" of a row`,
      [
        click(2, "A", {
          ...located,
          ways: [
            {
              rows: [
                {
                  kind: "li",
                  in: "text",
                  id: "room-4f9a2c7e11",
                  [key]: ODD_TEXT,
                },
              ],
            },
          ],
        }),
      ],
    ])
  ),
  "the locator in a row": [
    click(2, "A", {
      ...located,
      ways: [
        {
          rows: [{ kind: "li", in: "text", id: "room-4f9a2c7e11" }],
          locator: { by: "text", name: ODD_TEXT },
        },
      ],
    }),
  ],
  ...Object.fromEntries(
    [
      "ref",
      "leftAt",
      "isHost",
      "isBack",
      "isPassword",
      "row",
      "dialogs",
      "ways",
      "values",
    ].map((key) => [
      `"${key}" of an event`,
      [
        click(2, "A", { ...located, [key]: ODD_TEXT }),
        fill(3, "B", "x", { ...typedIn, [key]: ODD_TEXT }),
      ],
    ])
  ),
};
for (const [what, events] of Object.entries(WITH_TEXT)) {
  test(`${what} is never code in the browser test nor a part of its command, whatever the page writes there`, () => {
    const { text, run } = madeOf([
      open(1),
      ...events,
      click(4, "Add", located),
    ]);

    assert.doesNotMatch(codeOf(text), /leaked/u);
    // there is no test when no locator is left
    assert.doesNotMatch(run?.command ?? "", /leaked/u);
  });
}

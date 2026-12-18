// What was done on the page (lib/actions.ts), and how it is saved with a recording. The recorder that runs in the
// page is tried in a real Chromium, in demo/tests/clicks.spec.mjs.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  actionNote,
  actionText,
  addEvents,
  callsByAction,
  withVariables,
} from "../lib/actions.ts";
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
  named,
} from "./action-events.ts";
import { get, harEntry, itemAt, there } from "./helpers.ts";

// ---------- B1 and B2: from events to actions ----------

test("actions are in the order of their times, also when one arrives late", () => {
  const first = addEvents([], [open(1), click(5, "Last")]);

  assert.deepEqual(
    addEvents(first, [click(3, "Late")]).map(({ element }) =>
      element === null || element === undefined
        ? undefined
        : get(element, "name")
    ),
    [undefined, "Late", "Last"]
  );
  assert.equal(first.length, 2, "the list that was given is not changed");
});

test("an event that is not one is dropped: the page could have written it", () => {
  const bad = [
    null,
    5,
    { kind: "click" },
    click(1, "x", { element: null }),
    fill(2, "Name", 5),
    { ...open(3), at: "soon" },
    { ...open(3), kind: "hover" },
  ];

  assert.deepEqual(addEvents([], [...bad, click(4, "Add")]).map(actionText), [
    'Click "Add"',
  ]);
  assert.equal(
    itemAt(withVariables(addEvents([], [password(1, null)]), [], []), 0).secret,
    "QADADDY_PASSWORD"
  );
});

test("a click into a field and typing in it are one action with the final value, at the time of the click", () => {
  const clicked = addEvents(
    [],
    [
      click(1, "x", {
        ref: "field:Name",
        element: { tag: "input", name: "Name" },
      }),
    ]
  );
  assert.deepEqual(
    kinds(clicked),
    ["click"],
    "it shows before anything is typed"
  );

  const [typed, ...rest] = addEvents(clicked, [
    fill(2, "Name", "Lob"),
    click(2.5, "x", { ref: "field:Name" }),
    fill(3, "Name", "Lobby clock"),
  ]);

  assert.deepEqual(rest, []);
  assert.deepEqual(
    [
      there(typed, "the action").kind,
      there(typed, "the action").value,
      there(typed, "the action").at,
    ],
    ["fill", "Lobby clock", at(1)]
  );
});

test("typing in one field, another and the first again are three actions", () => {
  assert.deepEqual(
    addEvents(
      [],
      [fill(1, "Name", "a"), fill(2, "Zone", "b"), fill(3, "Name", "c")]
    ).map(({ value }) => value),
    ["a", "b", "c"]
  );
});

test("a page that a click loaded is not an opening of its own, and one without a click is", () => {
  const pages = (events: unknown[]): number =>
    addEvents([], events).filter(({ kind }) => kind === "open").length;

  assert.equal(
    pages([open(1), click(2, "Rooms"), open(2.1, `${SITE}/rooms`)]),
    1
  );
  assert.equal(
    pages([
      open(1),
      click(2, "Sign out"),
      open(2.1, `${SITE}/`),
      open(2.3, `${SITE}/sign-in`),
    ]),
    1,
    "a redirect by the page"
  );
  assert.equal(
    pages([open(1), open(2, `${SITE}/rooms`)]),
    2,
    "an address that was typed"
  );
  assert.equal(
    pages([open(1), click(2, "Save"), open(60, `${SITE}/rooms`)]),
    2,
    "long after the click"
  );
  assert.equal(
    pages([open(1), fill(2, "Search", "x"), open(2.1, `${SITE}/search?q=x`)]),
    2,
    "Enter in a form without a button: no click is there to repeat"
  );
  assert.equal(
    pages([
      open(1),
      click(2, "Rooms"),
      open(2.1, `${SITE}/rooms`),
      open(3, `${SITE}/`, { isBack: true }),
    ]),
    2,
    "the Back button of the browser"
  );
});

// How long after a click a page can begin to load and still have been opened by it. To another address it is shorter, because most
// clicks that lead there are lost, and then the click before must not take their place.
const LED_BY_CLICK: [
  where: string,
  page: string,
  seconds: number,
  kinds: string[],
][] = [
  [
    "at the same address 5 s after a click was opened by it",
    `${SITE}/rooms`,
    5,
    ["click"],
  ],
  [
    "at the same address more than 5 s after a click is an opening of its own",
    `${SITE}/rooms`,
    5.001,
    ["click", "open"],
  ],
  [
    "at another address 0.5 s after a click was opened by it",
    "https://pay.test/checkout",
    0.5,
    ["click"],
  ],
  [
    "at another address more than 0.5 s after a click is an opening of its own",
    "https://pay.test/checkout",
    0.501,
    ["click", "open"],
  ],
];
for (const [where, page, seconds, wanted] of LED_BY_CLICK) {
  test(`a page ${where}`, () => {
    assert.deepEqual(
      kinds(addEvents([], [click(2, "Go"), open(2 + seconds, page)])),
      wanted
    );
  });
}

test("a question of the browser that came before any action belongs to none, and is dropped", () => {
  assert.deepEqual(
    addEvents(
      [],
      [{ kind: "dialog", type: "alert", isAccepted: true, at: at(1) }]
    ),
    []
  );
});

test("typing keeps the row of the field as it was at the click into it, before the typing changed the page", () => {
  const waysTo = (id: string) => [{ rows: [{ kind: "li", in: "text", id }] }];

  const [typed] = addEvents(
    [],
    [
      click(1, "x", { ref: "field:Name", ways: waysTo("before-1234") }),
      fill(2, "Name", "Lobby", { ways: waysTo("after-1234") }),
    ]
  );

  assert.deepEqual(there(typed, "the action").ways, waysTo("before-1234"));
});

// ---------- B3: what could not be recorded ----------

test("a click that left for another address: the new page is an opening with a note, until the click arrives", () => {
  const actions = addEvents(
    [],
    [open(1), open(3, "https://pay.test/checkout")]
  );
  assert.deepEqual(kinds(actions), ["open", "open"]);
  assert.equal(actionNote(actions, 0), "");
  assert.equal(
    actionNote(actions, 1),
    "This page has another address than the one before. If a click led here, it could not be read. Go back to the first address and it is added."
  );

  const back = addEvents(actions, [
    click(2.99, "Pay"),
    open(9, `${SITE}/`, { isBack: true }),
  ]);

  assert.deepEqual(kinds(back), ["open", "click", "open"]);
  assert.equal(get(itemAt(back, 1), "element", "name"), "Pay");
  assert.equal(
    actionNote(back, 2),
    "",
    "the click is there, so nothing is missing"
  );
});

test("another click shortly before does not hide that the click to another address is missing", () => {
  const agree = event("check", 2, {
    element: { tag: "input", name: "I agree" },
    ref: "c",
    field: "",
  });
  const actions = addEvents(
    [],
    [open(1), agree, open(3, "https://pay.test/checkout")]
  );

  assert.deepEqual(kinds(actions), ["open", "check", "open"]);
  assert.match(actionNote(actions, 2), /^This page has another address/u);
  assert.deepEqual(kinds(addEvents(actions, [click(2.99, "Pay")])), [
    "open",
    "check",
    "click",
  ]);
});

test("a page opened by hand ends what a click can have loaded", () => {
  const actions = addEvents(
    [],
    [
      open(1),
      click(2, "Save"),
      open(9, `${SITE}/typed`),
      open(9.5, `${SITE}/again`),
    ]
  );

  assert.deepEqual(kinds(actions), ["open", "click", "open", "open"]);
});

test("a late click lands at its right place with two pages in between", () => {
  const actions = addEvents(
    [],
    [open(1), open(3, "https://pay.test/a"), open(20, "https://bank.test/b")]
  );

  const back = addEvents(actions, [
    click(2.99, "Pay"),
    open(30, `${SITE}/`, { isBack: true }),
  ]);

  assert.deepEqual(
    back.map(({ kind, page }) => `${kind} ${new URL(page).host}`),
    [
      "open localhost:3000",
      "click localhost:3000",
      "open bank.test",
      "open localhost:3000",
    ]
  );
});

test("a frame and a closed shadow root are said in words", () => {
  const actions = addEvents(
    [],
    [
      open(1),
      event("frame", 2, {
        element: { tag: "iframe", name: "Payment" },
        ref: "f",
      }),
      click(3, "", { element: { tag: "color-box", name: "" }, isHost: true }),
    ]
  );

  assert.equal(
    actionText(itemAt(actions, 1)),
    'Not recorded: what you did in the embedded frame "Payment"'
  );
  assert.equal(actionText(itemAt(actions, 2)), "Click <color-box>");
  assert.equal(
    actionNote(actions, 2),
    "The page hides what is inside this element, so the click is noted on the whole element."
  );
});

// ---------- B4: secrets in what was typed ----------

test("a password field gives the name of a variable, made from the name of the field as the scripts make it", () => {
  const nameFor = (field: unknown) =>
    itemAt(withVariables(addEvents([], [password(1, field)]), [], []), 0)
      .secret;

  assert.deepEqual(
    ["password", "newPassword", "user[password]", "pw", ""].map(nameFor),
    [
      "QADADDY_PASSWORD",
      "QADADDY_NEW_PASSWORD",
      "QADADDY_PASSWORD",
      "QADADDY_PW",
      "QADADDY_PASSWORD",
    ]
  );
});

test("typed text that a request sends as a secret becomes the variable of that secret, and the address of a sign-in QADADDY_EMAIL", () => {
  const entries = [
    harEntry({
      method: "POST",
      url: `${API}/login`,
      headers: { "X-Api-Key": "key-5f5f5f5f5f" },
      body: { email: "ann@example.com", password: "hunter22", label: "Desk" },
      second: 9,
    }),
  ];
  const actions = named(
    addEvents(
      [],
      [
        fill(1, "Address", "ann@example.com"),
        fill(2, "Shown", "hunter22"),
        fill(3, "Code", "key-5f5f5f5f5f"),
        fill(4, "Label", "Desk"),
      ]
    ),
    entries
  );

  assert.deepEqual(
    actions.map(({ secret, value }) => secret ?? `text ${value}`),
    ["QADADDY_EMAIL", "QADADDY_PASSWORD", "QADADDY_X_API_KEY", "text Desk"]
  );
  assert.doesNotMatch(JSON.stringify(actions), /ann@example|hunter22|key-5f/u);
});

test("a field with a secret name stays a variable when the request that sent it is removed", () => {
  const [action] = named(
    addEvents([], [fill(1, "Token", "abc123def456", { field: "apiToken" })]),
    []
  );

  assert.equal(there(action, "the action").secret, "QADADDY_API_TOKEN");
  assert.equal(there(action, "the action").value, undefined);
});

test("what an action says: text in quotes, a variable by its name, and long text cut", () => {
  const say = (more: {
    kind?: "fill" | "select" | "check" | "uncheck";
    value?: string;
    secret?: string;
  }) =>
    actionText({
      kind: "fill",
      at: at(1),
      page: `${SITE}/`,
      element: { tag: "input", name: "Name" },
      ...more,
    });

  assert.equal(actionText(open(1, `${SITE}/sign-in`)), `Open ${SITE}/sign-in`);
  assert.equal(actionText(click(1, "Create room")), 'Click "Create room"');
  assert.equal(
    actionText(click(1, "", { element: { tag: "a", name: "" } })),
    "Click <a>"
  );
  assert.equal(say({ value: "Lobby clock" }), 'Type "Lobby clock" in "Name"');
  assert.equal(say({ value: "" }), 'Empty "Name"');
  assert.equal(
    say({ secret: "QADADDY_PASSWORD" }),
    'Type the value of QADADDY_PASSWORD in "Name"'
  );
  assert.equal(
    say({ kind: "select", value: "Video" }),
    'Choose "Video" in "Name"'
  );
  assert.equal(say({ kind: "check" }), 'Tick "Name"');
  assert.equal(say({ kind: "uncheck" }), 'Untick "Name"');
  assert.equal(
    say({ value: "x".repeat(200) }),
    `Type "${"x".repeat(60)}…" in "Name"`
  );
});

// ---------- which click made which call ----------

test("a call belongs to the last action before it, with 2 ms of slack between the two clocks", () => {
  const entries = [0.5, 2, 3.998, 4.5, 9].map((seconds) => ({
    ...harEntry({ url: API }),
    startedDateTime: at(seconds),
  }));
  const actions = addEvents(
    [],
    [open(1), click(4, "Create"), click(5, "Nothing"), click(8, "Add")]
  );

  assert.deepEqual(callsByAction(actions, entries), {
    before: [0],
    byAction: [[1], [2, 3], [], [4]],
  });
  assert.deepEqual(callsByAction([], entries), {
    before: [0, 1, 2, 3, 4],
    byAction: [],
  });
});

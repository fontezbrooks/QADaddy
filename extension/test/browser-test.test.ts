// The browser test (lib/browser-test.ts) as text: the file, which calls it waits for, and how locators are saved. What it says of records
// is in browser-test-records.test.ts. demo/tests/browser.spec.mjs records on the demo site, runs the written test with the real
// Playwright and checks its types.

import assert from "node:assert/strict";
import { test } from "node:test";

import { browserTest, fromHar, toHar } from "../lib/recording.ts";
import type { Entry } from "../lib/types.ts";
import {
  API,
  ID,
  SITE,
  VERSION,
  at,
  call,
  click,
  doneIn,
  event,
  fill,
  open,
  password,
  recordingOf,
  refresh,
  role,
  room,
  textOf,
  waits,
} from "./browser-recordings.ts";
import type { More } from "./browser-recordings.ts";
import { get, harEntry, itemAt, there } from "./helpers.ts";

// ---------- the file ----------

test("an action is a step with its locator, and the call it made is awaited and checked", () => {
  const text = textOf(
    [
      call(5, "POST", "/api/rooms", { status: 201, response: room }),
      call(9, "DELETE", `/api/rooms/${ID}`),
    ],
    [
      open(1),
      fill(2, "Name", "Boardroom"),
      click(4.9, "Create room"),
      click(8.9, "Delete room"),
    ]
  );

  assert.deepEqual(text.match(/from '.*'/gu), ["from '@playwright/test'"]);
  assert.ok(
    text.includes(
      [
        '  await test.step("Open http://localhost:3000/", async () => {',
        "    newPage(calls);",
        `    await page.goto(\`\${BASE_URL}/\`);`,
        "  });",
        "",
        '  await test.step("Type \\"Boardroom\\" in \\"Name\\"", async () => {',
        '    await page.getByRole("textbox", { name: "Name", exact: true }).fill("Boardroom");',
        "  });",
        "",
        '  const rooms1 = await test.step("Click \\"Create room\\"", async () => {',
        `    const [response] = await answersTo(calls, [{ call: \`POST \${BASE_URL}/api/rooms\`, isNeeded: true }], async () => {`,
        '      await page.getByRole("button", { name: "Create room", exact: true }).click();',
        "    });",
        "    expect(response.status(), await refusal(response)).toBe(201);",
        "    const body = await bodyOf(response);",
        '    expect(body?.data?.id ?? "", "data.id, which a later step needs").not.toBe("");',
        '    expect(fieldChanges([body], {"data":{"id":"string","name":"string"}}, ""), "fields that changed since the recording").toEqual([]);',
        "    return body;",
        "  });",
      ].join("\n")
    ),
    text
  );
  assert.ok(
    text.includes(
      `answersTo(calls, [\`DELETE \${BASE_URL}/api/rooms/\${rooms1.data.id}\`]`
    ),
    text
  );
  assert.equal(text.includes(ID), false, "no id of the recording");
});

const NEWS = {
  element: { tag: "input", name: "News" },
  locator: role("News", "checkbox"),
};
const by = (locator: unknown) => click(2, "x", { locator });
const choose = (more: More) =>
  event("select", 2, {
    element: { tag: "select", name: "Days" },
    locator: { by: "testid", name: "days" },
    ...more,
  });
const WRITTEN: [what: string, action: unknown, code: string][] = [
  [
    "a click by test id",
    by({ by: "testid", name: "save-room" }),
    'page.getByTestId("save-room").click()',
  ],
  [
    "a click by role and a name with quotes",
    by({ by: "role", role: "link", name: 'Say "hi"' }),
    'page.getByRole("link", { name: "Say \\"hi\\"", exact: true }).click()',
  ],
  [
    "a click by label",
    by({ by: "label", name: "Password" }),
    'page.getByLabel("Password", { exact: true }).click()',
  ],
  [
    "a click by placeholder",
    by({ by: "placeholder", name: "Search" }),
    'page.getByPlaceholder("Search", { exact: true }).click()',
  ],
  [
    "a click by text",
    by({ by: "text", name: "Settings" }),
    'page.getByText("Settings", { exact: true }).click()',
  ],
  [
    "a click by CSS selector",
    by({ by: "css", name: "#nav > a" }),
    'page.locator("#nav > a").click()',
  ],
  [
    "a tick",
    event("check", 2, NEWS),
    'page.getByRole("checkbox", { name: "News", exact: true }).check()',
  ],
  [
    "a tick that is taken away",
    event("uncheck", 2, NEWS),
    'page.getByRole("checkbox", { name: "News", exact: true }).uncheck()',
  ],
  [
    "a choice with a comma in it",
    choose({ value: "Mon, early" }),
    'page.getByTestId("days").selectOption({ label: "Mon, early" })',
  ],
  [
    "a choice of several",
    choose({ value: "Mon, early, Tue", values: ["Mon, early", "Tue"] }),
    'page.getByTestId("days").selectOption([{ label: "Mon, early" }, { label: "Tue" }])',
  ],
  [
    "a choice of none",
    choose({ value: "", values: [] }),
    'page.getByTestId("days").selectOption([])',
  ],
  [
    "a field that is emptied",
    fill(2, "Name", ""),
    'page.getByRole("textbox", { name: "Name", exact: true }).fill("")',
  ],
];
for (const [what, action, code] of WRITTEN) {
  test(`${what} is written as Playwright has it`, () => {
    const text = textOf([], [open(1), action]);

    assert.equal(
      there(
        /\n {4}await (?<code>page\..*);\n/u.exec(
          itemAt(text.split("test.step("), 2)
        ),
        "the action"
      )[1],
      code
    );
  });
}

test("an element that looked like others is taken by its number, and a comment says that another run may find another one", () => {
  const text = textOf(
    [],
    [open(1), click(2, "Add", { locator: { ...role("Add"), nth: 1 } })]
  );

  assert.ok(
    text.includes(
      '    // Several elements looked like this one. Another run may find another one here.\n    await page.getByRole("button", { name: "Add", exact: true }).nth(1).click();\n'
    ),
    text
  );
});

test("the run command names the file, the browser it needs and the variables", () => {
  const { text, run } = browserTest(
    recordingOf([], [open(1), password(2), click(3, "Sign in")])
  );

  assert.deepEqual(run, {
    file: "clicks.spec.ts",
    intro:
      "Save as clicks.spec.ts in the test folder of your project and run with @playwright/test 1.50 or newer and its Chromium (npx playwright install chromium):",
    command: "QADADDY_PASSWORD='...' npx playwright test clicks.spec.ts",
  });
  assert.ok(text.includes(`// ${run.intro}  ${run.command}\n`));
  assert.match(
    text,
    /\/\/ A Playwright trace holds all this test types, sends and receives, the password too/u
  );
});

const search = (seconds: number, value: unknown, name: string) =>
  fill(seconds, "Search", value, { locator: role(name, "textbox") });

test("typing that goes on in one field is found by the name the field had at first", () => {
  const events = [
    open(1),
    click(2, "x", { ref: "field:Search", locator: role("Search", "textbox") }),
    search(3, "a", "Search"),
    click(4, "x", {
      ref: "field:Search",
      locator: role("Search, 2 found", "textbox"),
    }),
    search(5, "ab", "Search, 2 found"),
  ];
  const text = textOf([], events);

  assert.ok(
    text.includes(
      'await page.getByRole("textbox", { name: "Search", exact: true }).fill("ab");'
    ),
    text
  );
  assert.doesNotMatch(text, /2 found/u);
});

// ---------- B7: which calls are checked ----------

const send = (seconds: number, operationName: string): Entry =>
  call(seconds, "POST", "/graphql", { body: { operationName, query: "x" } });

test("a GraphQL call is recognised by its operation too", () => {
  const text = textOf(
    [send(5, "Me"), send(5.1, "AddRoom")],
    [open(1), click(4.9, "Create")]
  );

  assert.deepEqual(waits(text)['Click "Create"'], [
    "POST /graphql Me",
    "POST /graphql AddRoom",
  ]);
});

test("a left-out step and a call that got no answer are not awaited, and the click still happens", () => {
  const action = call(5, "POST", "/", { headers: { "Next-Action": "abc" } });
  const gone = {
    ...call(5.1, "POST", "/api/gone"),
    response: { status: 0, headers: [], content: {} },
  };
  const text = textOf([action, gone], [open(1), click(4.9, "Rename")]);

  assert.deepEqual(waits(text)['Click "Rename"'], []);
  assert.match(text, /name: "Rename", exact: true \}\)\.click\(\)/u);
  assert.doesNotMatch(
    text,
    /keepAnswers|answersTo/u,
    "a helper that nothing uses is left out"
  );
});

test("a call that came from an embedded frame is not awaited, and the count says so", () => {
  const text = textOf(
    [call(2.1, "POST", "/api/pay")],
    [
      open(1),
      event("frame", 2, { element: { tag: "iframe", name: "Pay" } }),
      click(8, "Done"),
    ]
  );

  assert.doesNotMatch(text, /POST \$\{BASE_URL\}\/api\/pay/u);
  assert.match(
    text,
    /\/\/ Not checked: 1 of the 1 recorded calls\. 1 from an embedded frame\.\n/u
  );
});

test("a redirect or a 304 may be another one now, and any other status is the recorded one", () => {
  const text = textOf(
    [
      call(5, "POST", "/api/go", { status: 303 }),
      call(9, "POST", "/api/bad", { status: 422 }),
    ],
    [open(1), click(4.9, "Go"), click(8.9, "Bad")]
  );

  assert.match(
    text,
    /expect\(response\.status\(\), await refusal\(response\)\)\.toBeLessThan\(400\);/u
  );
  assert.match(
    text,
    /expect\(response\.status\(\), await refusal\(response\)\)\.toBe\(422\);/u
  );
});

const name = (more?: More) => fill(2, "Name", "Ann", more);

const leaves = (script: string): boolean =>
  /\.fill\("Ann"\);\n {6}await page\.getByRole\("textbox", \{ name: "Name", exact: true \}\)\.blur\(\);/u.test(
    script
  );

test("a call made when a field was left makes the test leave the field, also when nothing was done after it", () => {
  const save = call(4.9, "POST", "/api/check-name");

  assert.equal(
    leaves(
      textOf([save], [open(1), name({ leftAt: at(4.9) }), click(5, "Next")])
    ),
    true
  );
  assert.equal(
    leaves(textOf([save], [open(1), name({ leftAt: at(4.9) })])),
    true,
    "the last action"
  );
  assert.equal(
    leaves(
      textOf([save], [open(1), name({ leftAt: at(4.9) }), click(60, "Next")])
    ),
    true,
    "long before the next one"
  );
  assert.equal(
    leaves(
      textOf(
        [save, call(8, "POST", "/api/check-name")],
        [
          open(1),
          name({ leftAt: at(4.9) }),
          fill(6, "Name", "Ann", { leftAt: at(7.9) }),
        ]
      )
    ),
    true,
    "typing that went on"
  );
  assert.doesNotMatch(
    textOf(
      [call(2.5, "GET", "/api/suggest")],
      [open(1), name({ leftAt: at(5) }), click(5.1, "Ann Lee")]
    ),
    /blur/u,
    "that would close the list of suggestions"
  );
  const recording = recordingOf([save], [open(1), name({ leftAt: at(4.9) })]);
  assert.equal(
    leaves(
      browserTest(fromHar(toHar(recording, { version: VERSION }).text)).text
    ),
    true,
    "from a file"
  );
  assert.equal(
    get(
      fromHar(
        toHar(recordingOf([save], [name({ leftAt: "soon" })]), {
          version: VERSION,
        }).text
      ).actions,
      0,
      "leftAt"
    ),
    undefined
  );
});

test("Fields not to check holds for the browser test too", () => {
  const recording = recordingOf(
    [call(5, "POST", "/api/rooms", { response: room })],
    [open(1), click(4.9, "Create")]
  );

  assert.match(
    browserTest({ ...recording, skipFields: ["data.id"] }).text,
    /fieldChanges\(\[body\], \{"data":\{"name":"string"\}\}/u
  );
  assert.doesNotMatch(
    browserTest({ ...recording, skipFields: ["the response"] }).text,
    /fieldChanges|keepAnswers/u
  );
});

// ---------- questions of the browser ----------

const dialogs = (...list: [type: string, isAccepted: boolean][]) => ({
  dialogs: list.map(([type, isAccepted]) => ({
    type,
    isAccepted,
    at: at(8),
  })),
});

test("a question is answered as the person did, and the call after it belongs to the click however long that took", () => {
  const text = textOf(
    [call(8.1, "DELETE", "/api/rooms/1"), call(19, "POST", "/api/x")],
    [
      open(1),
      click(4.9, "Delete", dialogs(["alert", true], ["confirm", true])),
      click(18.9, "Ask", dialogs(["confirm", false], ["prompt", true])),
    ]
  );

  assert.deepEqual(
    waits(text)['Click "Delete", then close the message, then press OK'],
    ["DELETE /api/rooms/1"]
  );
  assert.match(
    text,
    /const done = answerDialogs\(page, \["alert", "confirm: OK"\]\);/u
  );
  assert.match(
    text,
    /const done = answerDialogs\(page, \["confirm: Cancel", "prompt"\]\);/u
  );
  assert.match(
    text,
    /\/\/ The page asked for a text here\. What was typed is not recorded, so the test presses Cancel\./u
  );
  assert.doesNotMatch(textOf([], [open(1), click(2, "Menu")]), /ialog/u);
});

// ---------- GraphQL reads, and what is not checked ----------

const sendBody = (seconds: number, body: unknown): Entry =>
  call(seconds, "POST", "/graphql", { body });

test("a GraphQL query is a read, and everything else that is sent to it is a write", () => {
  const READS = [
    { query: 'query A($query: String) { a(mutation: "x") { id } }' },
    { query: "{ me { id } }" },
    { query: "# mutation\nfragment F on T { mutation } query B { ...F }" },
    [{ query: "query A { a }" }, { query: "{ b }" }],
    { operationName: "A", query: "query A { a } mutation B { b }" },
  ];
  const WRITES = [
    { query: "mutation A { a }" },
    { operationName: "A", extensions: { persistedQuery: { sha256Hash: "x" } } },
    [{ query: "{ a }" }, { query: "mutation B { b }" }],
    { operationName: "B", query: "query A { a } mutation B { b }" },
    { query: "subscription S { s }" },
  ];
  const isAwaited = (body: unknown): boolean =>
    there(
      waits(
        textOf(
          [
            sendBody(1.5, body),
            call(5, "POST", "/api/save"),
            sendBody(5.1, body),
          ],
          [open(1), click(4.9, "Go")]
        )
      )['Click "Go"'],
      "the step"
    ).length === 2;

  assert.deepEqual(
    READS.map(isAwaited),
    READS.map(() => false),
    "a refresh next to a write is noise"
  );
  assert.deepEqual(
    WRITES.map(isAwaited),
    WRITES.map(() => true)
  );
});

test("one line says how many calls are not checked and why, and a click of whose calls none is checked says so", () => {
  const text = textOf(
    [
      refresh(1.5),
      call(5, "POST", "/api/rooms"),
      refresh(5.1),
      refresh(5.2),
      call(8, "GET", "/api/late"),
      call(20, "GET", "/api/slow"),
      call(30, "POST", "/api/late"),
    ],
    [open(1), click(4.9, "Create"), click(15, "Menu")]
  );

  assert.match(
    text,
    /\/\/ Not checked: 5 of the 7 recorded calls\. 2 refreshes after a write, 2 reads that began late, 1 write that began late\.\n/u
  );
  assert.match(
    doneIn(text, 'Click "Menu"'),
    /\/\/ No call after this click is checked\./u
  );
  assert.doesNotMatch(doneIn(text, 'Click "Create"'), /No call/u);
});

// ---------- addresses ----------

test("the page is BASE_URL, and an API at another address BASE_URL_2", () => {
  const entries = [
    {
      ...harEntry({ method: "POST", url: `${API}/rooms`, response: room }),
      startedDateTime: at(5),
    },
  ];
  const text = textOf(entries, [open(1), click(4.9, "Create")]);

  assert.match(
    text,
    /const BASE_URL = process\.env\.BASE_URL \?\? "http:\/\/localhost:3000";\n {2}const BASE_URL_2 = process\.env\.BASE_URL_2 \?\? "https:\/\/api\.test";/u
  );
  assert.ok(text.includes(`[\`POST \${BASE_URL_2}/rooms\`]`));
});

test("a page at another address that a click may lead to is waited for before it is opened", () => {
  const text = textOf(
    [],
    [
      open(1),
      click(2, "Pay"),
      open(4, "https://pay.test/checkout"),
      open(30, `${SITE}/done`),
    ]
  );

  assert.ok(
    text.includes(
      "    // The click that led here may be missing. If the page does not come here by itself, the test opens it.\n"
    ),
    text
  );
  assert.ok(
    text.includes(
      `await page.waitForURL((url) => url.origin === new URL(BASE_URL_2).origin, { timeout: 5_000 }).catch(() => page.goto(\`\${BASE_URL_2}/checkout\`));`
    ),
    text
  );
  assert.ok(
    text.includes(`    await page.goto(\`\${BASE_URL}/done\`);`),
    "after an opened page there is no click to wait for"
  );
});

test("when the first opening was removed, the test still opens the page of the first action", () => {
  const recording = recordingOf(
    [call(0.5, "GET", "/api/me")],
    [click(1, "Menu", { page: `${SITE}/home` })]
  );

  assert.match(
    browserTest(recording).text,
    /await page\.goto\(`\$\{BASE_URL\}\/home`\)/u
  );
});

test("what was done in an embedded frame is a comment", () => {
  const text = textOf(
    [],
    [
      open(1),
      event("frame", 2, { element: { tag: "iframe", name: "Pay */ now\nx" } }),
      click(3, "Done"),
    ]
  );

  assert.match(
    text,
    /\n {2}\/\/ Not recorded: what you did in the embedded frame "Pay \*\/ now x"\n/u
  );
});

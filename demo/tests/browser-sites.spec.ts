// The browser test, run by the real Playwright against small sites that each do one thing.

import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, before, after } from "node:test";

import { chromium } from "playwright-core";
import type { Browser, Locator } from "playwright-core";

import type { Locator as Written } from "../../extension/lib/types.ts";
import {
  get,
  parse,
  there,
  fieldOf,
  removeAfter,
} from "../../extension/test/helpers.ts";
import {
  at,
  entry,
  role,
  action,
  click,
  testOf,
  ID,
  NEW_ID,
  OLD,
  NEW,
} from "./browser-entries.ts";
import {
  NODE_MODULES,
  html,
  json,
  play,
  projectIn,
  run,
} from "./browser-project.ts";
import { stepsOf, actionsIn } from "./browser-shared.ts";
import type { Chain } from "./browser-shared.ts";
import * as clicksPage from "./clicks-page.ts";
import { PASSWORD, checkLocator, until } from "./clicks-page.ts";
import {
  executablePath,
  serveExtension,
  skip,
  shownText,
} from "./panel-page.ts";
import { filesUnder, listen } from "./proxy.ts";
import { ranOf } from "./reading.ts";
import { build, start } from "./site.ts";
import type { Site } from "./site.ts";

// how often a run that could go wrong by chance is repeated
const TIMES = 5;

let dir: string;
let app: Site;
let extension: Site;
let browser: Browser;

before(async () => {
  if (skip) {
    return;
  }
  dir = mkdtempSync(path.join(tmpdir(), "qadaddy-browser-"));
  if (!process.env.SKIP_BUILD) {
    build();
  }
  [app, extension, browser] = await Promise.all([
    start(path.join(dir, "browser.db"), { AUTH_RATE_LIMIT: "off" }),
    serveExtension(),
    chromium.launch({ executablePath }),
  ]);
});

after(() =>
  removeAfter(dir, async () => {
    await browser?.close();
    await Promise.all([app?.stop(), extension?.stop()]);
  })
);

const withPage = (
  address: string,
  use: (beside: clicksPage.Beside) => Promise<void>
): Promise<void> => clicksPage.withPage({ browser, extension }, address, use);

const makeProject = (text: string): string => projectIn(dir, text);

// ---------- the demo ----------

// the chain, recorded once for all the tests
let recorded: Promise<Chain> | undefined;

/** Signs in, makes a clock, a room and a key on the demo, and takes the browser test from the panel. No repeated row is used. */
const recordChain = (): Promise<Chain> =>
  (recorded ??= (async () => {
    let found: Chain | undefined;
    await withPage(
      `${app.base}/sign-in`,
      async ({ page, panel, begin, toggle, list, save }) => {
        await begin();
        const form = (button: string): Locator =>
          page.locator("form", {
            has: page.getByRole("button", { name: button }),
          });
        const used: (Written | undefined)[] = [];
        const step = async (
          target: Locator,
          act = () => target.click()
        ): Promise<void> => {
          const { locator, result } = await checkLocator(page, target);
          assert.equal(result, "right", JSON.stringify(locator));
          used.push(locator);
          await act();
        };
        const type = (target: Locator, text: string): Promise<void> =>
          step(target, async () => {
            await target.click();
            await page.keyboard.type(text);
          });
        await type(page.getByLabel("Password"), PASSWORD);
        await step(form("Sign in").getByRole("button"));
        await page.getByRole("heading", { name: "Assets and Rooms" }).waitFor();
        await type(form("Create asset").getByLabel("Name"), "Lobby clock");
        await step(form("Create asset").getByRole("button"));
        await page.getByText("Created Lobby clock").waitFor();
        await type(form("Create room").getByLabel("Name"), "Boardroom");
        await step(form("Create room").getByRole("button"));
        await page.getByText("Created Boardroom").waitFor();
        await step(page.locator(".keys > summary"));
        await type(form("Create key").getByLabel("Name"), "Robot");
        await step(form("Create key").getByRole("button"));
        await page.getByText("Created the key Robot").waitFor();
        await step(page.getByRole("checkbox"));
        await page
          .getByText("This page now calls the API with the key")
          .waitFor();
        await step(page.getByLabel("Type"), async () => {
          await page.getByLabel("Type").focus();
          await page.keyboard.press("v");
        });
        await until(async () => {
          const listed = await list();
          return listed.some(([text]) => text === 'Choose "Video" in "Type"');
        }, "the choice");
        await toggle();
        await until(() => panel.locator("#save").isEnabled(), "the last click");
        await panel.check("input[name=language][value=browser]");
        const text = await panel.locator("#output").inputValue();
        const file = await save();

        assert.deepEqual(
          actionsIn(file).flatMap((one) =>
            get(one, "kind") === "open" ? [] : [get(one, "locator")]
          ),
          used,
          "what was recorded at the event"
        );
        found = {
          text,
          file,
          list: await list(),
          run: await shownText(panel.locator("#run")),
          note: await shownText(panel.locator("#note")),
          signIn: await shownText(panel.locator("#sign-in")),
          hint: await shownText(panel.locator("#output-note")),
          hasSkipFields: await panel.locator("#skip-fields").isVisible(),
        };
      }
    );
    return there<Chain | undefined>(found, "the recorded chain");
  })());

// ---------- small sites ----------

const typed = action("fill", 2, {
  element: { tag: "input", name: "Password" },
  secret: "QADADDY_PASSWORD",
  locator: { by: "label", name: "Password" },
});
// The page goes to the next one as soon as the answer is there: without reading it, or after it.
const LEAVING = {
  "without reading the answer": "then(() => { location.href = '/home'; })",
  "right after reading the answer":
    "then((r) => r.json()).then(() => { location.href = '/home'; })",
};

for (const [name, leave] of Object.entries(LEAVING)) {
  test(
    `a page that signs in and moves on at once, ${name}: the answer is read every time, and its id is used later`,
    { skip },
    async () => {
      const site = await listen((call, response) => {
        if (call.url === "/api/sign-in") {
          json(response, { user: { id: NEW_ID, name: "Ann" } });
        } else if (call.url.startsWith("/api/")) {
          json(response, { ok: true });
        } else if (call.url === "/home") {
          html(
            response,
            `<button onclick="fetch('/api/users/${NEW_ID}')">Profile</button>`
          );
        } else {
          html(
            response,
            `<label>Password <input type="password"></label><button onclick="fetch('/api/sign-in', { method: 'POST' }).${leave}">Sign in</button>`
          );
        }
      });
      try {
        const text = testOf(
          [
            entry(3, "POST", "/api/sign-in", { user: { id: ID, name: "Ann" } }),
            entry(9, "GET", `/api/users/${ID}`, { ok: true }),
          ],
          [typed, click(2.9, "Sign in"), click(8.9, "Profile")]
        );
        const folder = makeProject(text);

        const { code, printed } = await play(
          folder,
          { QADADDY_PASSWORD: "x", BASE_URL: site.base },
          [`--repeat-each=${TIMES}`]
        );

        assert.equal(code, 0, printed);
        assert.match(printed, new RegExp(`${TIMES} passed`, "u"));
        assert.equal(
          site.received.filter(({ url }) => url === `/api/users/${NEW_ID}`)
            .length,
          TIMES
        );
      } finally {
        await site.stop();
      }
    }
  );
}

test(
  "a call that does not come fails after 10 seconds with its method and address",
  { skip },
  async () => {
    const site = await listen((call, response) =>
      html(response, "<button>Save</button>")
    );
    try {
      const { code, printed } = await play(
        makeProject(
          testOf([entry(3, "POST", "/api/save", {})], [click(2.9, "Save")])
        ),
        { BASE_URL: site.base }
      );

      assert.equal(code, 1);
      assert.match(printed, /› Click "Save"/u);
      assert.match(
        printed,
        /no answer to POST http:\/\/127\.0\.0\.1:\d+\/api\/save/u
      );
    } finally {
      await site.stop();
    }
  }
);

test(
  "an element that is gone, or a field that takes no text, fails at its action, and the password is neither printed nor written",
  { skip },
  async () => {
    const site = await listen((call, response) =>
      html(
        response,
        call.url === "/sign-in"
          ? '<label>Password <input type="password" disabled></label>'
          : ""
      )
    );
    const secret = "never-print-this-1";
    try {
      const folder = makeProject(testOf([], [typed, click(3, "Sign in")]));
      const { code, printed } = await play(
        folder,
        { QADADDY_PASSWORD: secret, BASE_URL: site.base },
        ["--reporter=list,./steps.cjs"]
      );

      assert.equal(code, 1);
      assert.match(
        printed,
        /› Type the value of QADADDY_PASSWORD in "Password"/u
      );
      assert.match(printed, /element is not enabled/u);
      assert.equal(printed.includes(secret), false, printed);
      const written = filesUnder(folder)
        .filter((file) => !file.includes("node_modules"))
        .map((file) => readFileSync(file, "utf-8"))
        .join("\n");
      assert.equal(written.includes(secret), false);

      const gone = await play(
        makeProject(
          testOf([entry(3, "POST", "/api/in", {})], [click(2.9, "Sign in")])
        ),
        { BASE_URL: site.base }
      );
      assert.match(
        gone.printed,
        /waiting for getByRole\('button', \{ name: 'Sign in', exact: true \}\)/u,
        'not "the call did not come"'
      );
    } finally {
      await site.stop();
    }
  }
);

test(
  "a click that leads to another address by itself is followed, and else the test opens that address",
  { skip },
  async () => {
    const to = await listen((_call, response) =>
      html(response, "<button>Pay</button>")
    );
    const from = await listen((call, response) =>
      html(
        response,
        call.url === "/sign-in"
          ? `<button onclick="setTimeout(() => { location.href = '${to.base}/auto'; }, 700)">Go</button><button>Stay</button>`
          : ""
      )
    );
    try {
      for (const [name, opened] of [
        ["Go", "/auto"],
        ["Stay", "/checkout"],
      ] as const) {
        const actions = [
          click(2, name),
          action("open", 4, { page: "https://pay.test/checkout" }),
          { ...click(6, "Pay"), page: "https://pay.test/checkout" },
        ];
        const { code, printed } = await play(makeProject(testOf([], actions)), {
          BASE_URL: from.base,
          BASE_URL_2: to.base,
        });

        assert.equal(code, 0, printed);
        assert.deepEqual(
          to.received
            .map(({ url }) => url)
            .filter((url) => url !== "/favicon.ico"),
          [opened]
        );
        to.received.length = 0;
      }
    } finally {
      await Promise.all([from.stop(), to.stop()]);
    }
  }
);

const graphql = (seconds: number, name: string) =>
  entry(
    seconds,
    "POST",
    "/graphql",
    { data: { [name]: 1 } },
    { body: { operationName: name, query: "x" } }
  );

test(
  "a GraphQL call, two calls of one action and an id between them, a form, a 304 and a choice of several run as written",
  { skip },
  async () => {
    const page = `<label>Days <select multiple><option>Mon, early</option><option>Tue</option><option>Wed</option></select></label><label>Nick <input onchange="fetch('/api/check', { method: 'POST' })"></label>
    <button onclick="go()">Create</button><script>
    const send = (operationName) => fetch('/graphql', { method: 'POST', body: JSON.stringify({ operationName, query: 'x' }, null, 2) });
    const go = async () => { await send('Noise'); await send('Add'); const { id } = await (await fetch('/api/rooms', { method: 'POST' })).json(); await fetch('/api/rooms/' + id + '/assets?x=1', { method: 'POST' }); };</script>`;
    const site = await listen((call, response) => {
      if (call.url === "/graphql") {
        json(response, {
          data: { [String(get(parse(call.body), "operationName"))]: 1 },
        });
      } else if (call.url === "/api/rooms") {
        json(response, { id: NEW_ID }, 201);
      } else if (call.url.startsWith("/api/")) {
        json(response, {});
      } else {
        html(response, page);
      }
    });
    const pick = action("select", 1, {
      element: { tag: "select", name: "Days" },
      value: "Mon, early, Wed",
      values: ["Mon, early", "Wed"],
      locator: role("listbox", "Days"),
    });
    const nick = action("fill", 2, {
      element: { tag: "input", name: "Nick" },
      value: "Ann",
      leftAt: at(4.94),
      locator: role("textbox", "Nick"),
    });
    const entries = [
      entry(4.95, "POST", "/api/check", {}),
      graphql(5.1, "Add"),
      entry(5.2, "POST", "/api/rooms", { id: ID }, { status: 201 }),
      entry(5.3, "POST", `/api/rooms/${ID}/assets?x=1`, {}),
    ];
    try {
      const { code, printed } = await play(
        makeProject(testOf(entries, [pick, nick, click(5, "Create")])),
        { BASE_URL: site.base },
        ["--reporter=json"]
      );

      assert.equal(code, 0, printed);
      assert.deepEqual(stepsOf(printed).at(-1), [
        'Click "Create"',
        "2. POST /graphql Add",
        "3. POST /api/rooms",
        "4. POST /api/rooms/{rooms3.id}/assets",
      ]);
    } finally {
      await site.stop();
    }
  }
);

test(
  "a field that saves itself when it is left, as the last thing that was done: recorded, written and run",
  { skip },
  async () => {
    const site = await listen((call, response) =>
      call.url.startsWith("/api/")
        ? json(response, { ok: true })
        : html(
            response,
            `<label>Nick <input onchange="fetch('/api/save', { method: 'POST' })"></label>`
          )
    );
    try {
      await withPage(
        `${site.base}/`,
        async ({ page, panel, begin, toggle, list }) => {
          await begin();
          await page.getByLabel("Nick").click();
          await page.keyboard.type("Ann");
          await page.keyboard.press("Tab");
          await until(async () => {
            const listed = await list();
            return listed.at(-1)?.[1].length === 1;
          }, "the call");
          await toggle();
          await panel.check("input[name=language][value=browser]");

          const { code, printed } = await play(
            makeProject(await panel.locator("#output").inputValue()),
            {}
          );

          assert.equal(code, 0, printed);
        }
      );
    } finally {
      await site.stop();
    }
  }
);

const namedCall = (seconds: number, name: string) =>
  entry(
    seconds,
    "POST",
    "/graphql",
    { data: { [name]: 1 } },
    { body: { operationName: name } }
  );

test(
  "calls to one address at the same time each keep their own answer, in the order they were sent",
  { skip },
  async () => {
    const ids = [NEW_ID, "aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb"];
    const page = `<button onclick="go()">Create two</button><button onclick="fetch('/api/rooms/${ids[1]}', { method: 'DELETE' })">Delete</button><script>
    const send = (url, body) => fetch(url, { method: 'POST', body: JSON.stringify(body) });
    const go = () => { send('/graphql', { operationName: 'Slow' }); send('/graphql', { operationName: 'Fast' }); send('/api/rooms', { n: 0 }); send('/api/rooms', { n: 1 }); };</script>`;
    const site = await listen((call, response) => {
      const body = call.body === "" ? {} : parse(call.body);
      const [operationName, n] = [get(body, "operationName"), get(body, "n")];
      const isSlow = operationName === "Slow" || n === 0;
      const record = { id: ids[Number(n)], [`only${n}`]: 1 };
      const apiAnswer = call.method === "DELETE" ? {} : record;
      const answer =
        call.url === "/graphql"
          ? { data: { [String(operationName)]: 1 } }
          : apiAnswer;
      if (call.url === "/sign-in") {
        html(response, page);
      } else {
        setTimeout(() => json(response, answer), isSlow ? 300 : 0);
      }
    });
    const rooms = [ID, "cccccccc-1111-4222-8333-dddddddddddd"].map((id, n) =>
      entry(
        3.1 + n / 100,
        "POST",
        "/api/rooms",
        { id, [`only${n}`]: 1 },
        { body: { n } }
      )
    );
    const entries = [
      namedCall(3, "Slow"),
      namedCall(3.01, "Fast"),
      ...rooms,
      entry(9, "DELETE", "/api/rooms/cccccccc-1111-4222-8333-dddddddddddd", {}),
    ];
    try {
      const { code, printed } = await play(
        makeProject(
          testOf(entries, [click(2.9, "Create two"), click(8.9, "Delete")])
        ),
        { BASE_URL: site.base },
        [`--repeat-each=${TIMES}`]
      );

      assert.equal(code, 0, printed);
    } finally {
      await site.stop();
    }
  }
);

// ---------- types ----------

test("the written tests pass a strict type check", { skip }, async () => {
  const folder = path.join(dir, "types");
  mkdirSync(folder);
  symlinkSync(NODE_MODULES, path.join(folder, "node_modules"));
  const elsewhere = action("open", 9, { page: "https://pay.test/a" });
  const all = [
    typed,
    click(2.9, "Sign in"),
    action("frame", 3, { element: { tag: "iframe", name: "x" } }),
    { ...click(4, "Add"), locator: { ...role("button", "Add"), nth: 1 } },
    elsewhere,
  ];
  const texts = [
    await fieldOf(recordChain(), "text"),
    testOf([], all),
    testOf(
      [
        entry(3, "POST", "/api/a", { id: ID }),
        entry(3.1, "POST", `/api/a/${ID}`, { id: 1 }),
        entry(3.2, "POST", "/api/c", "", { status: 204 }),
      ],
      all
    ),
    testOf([entry(3, "POST", "/api/a", "", { status: 204 })], all),
    testOf(
      ["a", "b"].map((type, index) =>
        entry(3 + index / 10, "GET", `/api/a?type=${type}`, { [type]: 1 })
      ),
      [click(2.9, "Go")]
    ),
    testOf(
      [
        entry(1, "GET", "/api/rooms", { data: [OLD] }),
        entry(5, "DELETE", `/api/rooms/${ID}`, {}),
      ],
      [
        {
          ...click(4.9, "Delete"),
          row: {
            rows: [{ kind: "li", in: "text", id: ID }],
            locator: role("button", "Delete"),
          },
        },
      ]
    ),
    testOf(
      [
        entry(1, "GET", "/api/r", { data: [OLD] }),
        entry(3, "POST", "/api/r", "", { status: 204 }),
        entry(3.1, "GET", "/api/r", { data: [NEW, OLD] }),
        entry(5, "POST", "/graphql", {}, { body: { query: "{ a }" } }),
      ],
      [
        {
          ...click(2.9, "Go"),
          dialogs: [{ type: "confirm", isAccepted: true, at: at(2.95) }],
        },
        {
          ...click(4.9, "Open"),
          row: {
            rows: [{ kind: "li", in: "text", id: NEW_ID }],
            locator: role("button", "Open"),
          },
        },
        {
          ...click(6, "Add"),
          locator: { ...role("button", "Add"), nth: 1, of: 2 },
        },
      ]
    ),
    testOf([], [click(2, "Save")], true),
    testOf([entry(3, "POST", "/api/r", {})], [typed, click(2.9, "Go")], true),
    testOf([], [click(2, "Save")], false, {}),
    testOf([entry(3, "POST", "/api/r", {})], [typed, click(2.9, "Go")], true, {
      known: "../a.har.json-accessibility.json",
    }),
  ];
  for (const [index, text] of texts.entries()) {
    writeFileSync(path.join(folder, `clicks-${index}.spec.ts`), text);
  }
  writeFileSync(
    path.join(folder, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        noUncheckedIndexedAccess: true,
        noUnusedLocals: true,
        noEmit: true,
        skipLibCheck: true,
        module: "nodenext",
        types: [],
      },
      include: ["*.spec.ts"],
    })
  );

  const result = await ranOf(
    run(process.execPath, [
      path.join(NODE_MODULES, "typescript/bin/tsc"),
      "-p",
      folder,
    ])
  );

  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
});

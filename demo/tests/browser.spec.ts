// The browser test, from the recording to the run: a chain is recorded on the demo site in a real Chromium, the fourth
// output of the panel is saved in a Playwright project and started with the real test runner. Then against answers that
// changed, and against small sites that move on at once, never answer or have lost an element. Pages with rows and calls
// with one name are in browser-rows.spec.ts.
// Run alone:   node --test tests/browser.spec.ts

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, before, after } from "node:test";

import { chromium } from "playwright-core";
import type { Browser, Locator } from "playwright-core";

import { browserTest, fromHar } from "../../extension/lib/recording.ts";
import type { Locator as Written } from "../../extension/lib/types.ts";
import {
  get,
  itemAt,
  parse,
  recordOf,
  there,
  removeAfter,
} from "../../extension/test/helpers.ts";
import { play, projectIn } from "./browser-project.ts";
import { stepsOf, actionsIn } from "./browser-shared.ts";
import type { Chain } from "./browser-shared.ts";
import * as clicksPage from "./clicks-page.ts";
import {
  PASSWORD,
  checkLocator,
  create,
  signIn,
  until,
} from "./clicks-page.ts";
import { surveyLocators, surveyRows } from "./clicks-survey.ts";
import {
  executablePath,
  serveExtension,
  skip,
  shownText,
} from "./panel-page.ts";
import { changedSite, filesUnder } from "./proxy.ts";
import type { Call } from "./proxy.ts";
import { itemsOf } from "./reading.ts";
import { build, start } from "./site.ts";
import type { Site } from "./site.ts";

const SIGNED_OUT =
  "This browser test starts signed out. Record from the sign-in page.";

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
          actionsIn(file).flatMap((action) =>
            get(action, "kind") === "open" ? [] : [get(action, "locator")]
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

test(
  "a chain recorded on the demo: each locator finds the one element that was used, and the browser test passes on its first run and on the next",
  { skip },
  async () => {
    const {
      text,
      run: shown,
      note,
      signIn: line,
      hint,
      hasSkipFields,
    } = await recordChain();
    const folder = makeProject(text);

    assert.match(
      shown,
      /^Save as clicks\.spec\.ts in the test folder of your project [^']*:\s+npx playwright test clicks\.spec\.ts$/u
    );
    assert.equal(note, "");
    assert.match(
      line,
      /^Step \d+ signs in: POST \/api\/auth\/sign-in\/email\. Each run signs in again with the recorded user name and password\.$/u,
      "the panel names the sign-in above the script"
    );
    assert.match(
      hint,
      /is found by the id of its record\. The file keeps that id and nothing else of the row\./u
    );
    assert.equal(hasSkipFields, true);
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      // as copied: it types the recorded password, with nothing set
      const { code, printed } = await play(folder, {}, ["--reporter=json"]);

      assert.equal(code, 0, printed);
      const steps = stepsOf(printed);
      assert.equal(steps.length, 12);
      assert.deepEqual(
        steps.find(([title]) => title === 'Click "Create room"'),
        ['Click "Create room"']
      );
    }
    assert.match(text, /`POST \$\{BASE_URL\}\/api\/rooms`/u);
    assert.match(text, /`POST \$\{BASE_URL\}\/api\/auth\/sign-in\/email`/u);
    assert.match(text, /`POST \$\{BASE_URL\}\/api\/auth\/api-key\/create`/u);
  }
);

test(
  "every element of the demo that can be used has a locator that finds it alone",
  { skip },
  async () => {
    await withPage(`${app.base}/sign-in`, async ({ page, begin }) => {
      await begin();
      const all = [await surveyLocators(page)];
      await signIn(page);
      await create(page, "Lobby clock", "Create asset");
      await create(page, "Boardroom", "Create room");
      await page.locator(".keys > summary").click();
      all.push(await surveyLocators(page));
      const response = await page.request.get(`${app.base}/api/rooms`);
      const data: unknown = get(await response.json(), "data");
      const rows = await surveyRows(
        page,
        new Set(itemsOf(data).map(({ id }) => id))
      );
      assert.ok(
        rows.some(
          ({ kind, places, isKnown, result }) =>
            kind === "li" &&
            places.includes("text") &&
            isKnown &&
            result === "right"
        ),
        JSON.stringify(rows)
      );
      assert.deepEqual(
        rows.filter(({ result }) =>
          ["none", "several", "wrong"].includes(result)
        ),
        []
      );

      assert.ok(
        itemAt(all, 0).length >= 8 && itemAt(all, 1).length >= 30,
        `${all.map(({ length }) => length)}`
      );
      assert.deepEqual(
        all.flat().filter(({ result }) => result !== "right"),
        []
      );
    });
  }
);

const isCall = (call: Call, method: string, url: string): boolean =>
  call.method === method && call.url === url;
/** A site before the demo that passes pages on as they are, and JSON answers through `change`. */
const changedDemo = (change: (call: Call, json: unknown) => unknown) =>
  changedSite(app, change);

test(
  "when an answer loses a field, the browser test fails at the action that made the call and names the field, and prints no value",
  { skip },
  async () => {
    const { text } = await recordChain();
    const proxy = await changedDemo((call, json) => {
      if (!isCall(call, "POST", "/api/rooms")) {
        return json;
      }
      const { assetIds, ...room } = recordOf(get(json, "data"), "the new room");
      return { data: room };
    });
    try {
      const folder = makeProject(text);
      const { code, printed } = await play(folder, {
        QADADDY_PASSWORD: PASSWORD,
        BASE_URL: proxy.base,
      });

      assert.equal(code, 1);
      assert.match(printed, /› Click "Create room"/u);
      assert.match(printed, /fields that changed since the recording/u);
      assert.match(printed, /"data\.assetIds is missing"/u);
      const given = new Set(
        proxy.answers
          .join("\n")
          .match(/[0-9a-f]{8}-[0-9a-f-]{27}|[A-Za-z0-9]{32,}/gu)
      );
      assert.ok(given.size >= 4);
      for (const value of [...given, PASSWORD]) {
        assert.equal(printed.includes(value), false, `${value} is printed`);
      }
    } finally {
      await proxy.stop();
    }
  }
);

test(
  "when an answer has another status, the browser test fails at its action and shows what the server said",
  { skip },
  async () => {
    const { text } = await recordChain();

    const folder = makeProject(text);
    const { code, printed } = await play(folder, {
      QADADDY_PASSWORD: "wrong-password",
    });

    assert.equal(code, 1);
    assert.match(printed, /› Click "Sign in"/u);
    assert.match(
      printed,
      /The server answered 401: .*Invalid email or password/u
    );
    const written = filesUnder(path.join(folder, "test-results"))
      .map((file) => readFileSync(file, "utf-8"))
      .join("\n");
    assert.match(
      written,
      /textbox "Password"/u,
      "the picture of the page that Playwright writes"
    );
    assert.doesNotMatch(printed + written, /wrong-password/u);
  }
);

test(
  "the password is in no step title: the HTML report shows those, also of a run that passed",
  { skip },
  async () => {
    const { text } = await recordChain();

    const { code, printed } = await play(
      makeProject(text),
      { QADADDY_PASSWORD: PASSWORD },
      ["--reporter=./steps.cjs"]
    );

    assert.equal(code, 0, printed);
    assert.match(
      printed,
      /Fill "Lobby clock"/u,
      "the report has what else was typed"
    );
    assert.equal(printed.includes(PASSWORD), false);
  }
);

test(
  "the password is in no locator and no recorded click, and the browser test holds it only as the default of QADADDY_PASSWORD, from the sign-in call",
  { skip },
  async () => {
    const { text, file } = await recordChain();
    const recording = fromHar(file);

    assert.deepEqual(
      text.split("\n").filter((line) => line.includes(PASSWORD)),
      [
        `  const QADADDY_PASSWORD = process.env.QADADDY_PASSWORD ?? ${JSON.stringify(PASSWORD)};`,
      ]
    );
    assert.equal(JSON.stringify(recording.actions).includes(PASSWORD), false);
    assert.equal(
      browserTest(recording, { redact: false }).text,
      text,
      "the reopened file gives the same test"
    );
    assert.equal(
      browserTest(recording, { redact: true }).text.includes(PASSWORD),
      false
    );
  }
);

test(
  "the browser test is the fourth output: it is missing when the box was off, and says why",
  { skip },
  async () => {
    await withPage(
      `${app.base}/sign-in`,
      async ({ page, panel, toggle, begin, save }) => {
        const output = () => panel.locator("#output").inputValue();
        await panel.check("input[name=language][value=browser]");
        await panel.uncheck("#clicks");
        await toggle();
        await toggle();
        assert.equal(
          await output(),
          '// No browser test: no clicks were recorded. Tick "Record clicks" and record again.\n'
        );
        assert.equal(await shownText(panel.locator("#run")), "");

        await signIn(page);
        await panel.check("#clicks");
        await begin();
        await create(page, "Late room", "Create room");
        await until(async () => {
          const written = await output();
          return written.includes('Click \\"Create room\\"');
        }, "the test");
        assert.equal(await shownText(panel.locator("#note")), SIGNED_OUT);
        await panel.check("input[name=language][value=playwright]");
        assert.match(
          await shownText(panel.locator("#note")),
          /the script sends the session cookie that the browser had, as QADADDY_COOKIE\. That cookie runs out: record again from the sign-in page\.$/u,
          "the API test has a variable for that, and it runs out"
        );
        assert.equal(
          await shownText(panel.locator("#sign-in")),
          "",
          "no sign-in was recorded"
        );
        assert.equal(await shownText(panel.locator("#output-note")), "");

        await toggle();
        await until(() => panel.locator("#save").isEnabled(), "the last click");
        const saved = await save();
        const log = recordOf(get(parse(saved), "log"), "the saved log");
        const withoutLocators = actionsIn(saved).map((action) => {
          const { locator, ...more } = recordOf(action, "an action");
          return more;
        });
        const old = {
          log: {
            ...log,
            _QADaddy: {
              ...recordOf(log._QADaddy, "what QADaddy saves"),
              actions: withoutLocators,
            },
          },
        };
        await panel.check("input[name=language][value=browser]");
        await panel.locator("#file").setInputFiles({
          name: "old.har.json",
          mimeType: "application/json",
          buffer: Buffer.from(JSON.stringify(old)),
        });
        await until(async () => {
          const written = await output();
          return written.startsWith(
            "// No browser test: 2 of the 2 recorded actions have no locator"
          );
        }, "the comment");
      }
    );
  }
);

// The panel in a real page: the list of typed values, the tick of each one, and what it does to the script and to the file.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";

import { chromium } from "playwright-core";
import type { Browser, Locator, Page } from "playwright-core";

import { addEvents } from "../../extension/lib/actions.ts";
import {
  click,
  fill,
  recordingOf,
  save,
} from "../../extension/test/action-events.ts";
import { get, parse } from "../../extension/test/helpers.ts";
import { call } from "../../extension/test/unique-shared.ts";
import {
  executablePath,
  serveExtension,
  shownText,
  skip,
} from "./panel-page.ts";
import { FAKE_CHROME } from "./panel-shared.ts";
import type { Site } from "./site.ts";

let extension: Site;
let browser: Browser;

before(async () => {
  if (skip) {
    return;
  }
  extension = await serveExtension();
  browser = await chromium.launch({ executablePath });
});
after(async () => {
  await browser?.close();
  await extension?.stop();
});

const ENTRIES = [
  call(5, "POST", "/rooms", {
    body: {
      name: "Boardroom",
      code: "Conference-Room-42",
      owner: "jane@example.com",
      made: "by the page",
    },
  }),
  call(6, "GET", "/rooms?name=Boardroom"),
];
const TYPED = [
  fill(1, "Name", "Boardroom"),
  fill(2, "Code", "Conference-Room-42"),
  fill(3, "Mail", "jane@example.com"),
  click(4, "Create"),
];
/** A saved file of the calls, with these events of the page. */
const fileOf = (events: unknown[]): string =>
  save(recordingOf(ENTRIES, { actions: addEvents([], events) })).text;

const open = async (page: Page, text: string): Promise<void> => {
  await page.locator("#file").setInputFiles({
    name: "saved.har.json",
    mimeType: "application/json",
    buffer: Buffer.from(text),
  });
  await page.getByText("Opened saved.har.json.").waitFor();
};
/** Opens the panel with the file in it, and closes it after `check`. */
const withPanel = async (
  text: string,
  check: (page: Page) => Promise<void>
): Promise<void> => {
  const page = await browser.newPage();
  try {
    await page.addInitScript(FAKE_CHROME);
    await page.goto(`${extension.base}/panel.html`);
    await page.fill("#origins", "");
    await open(page, text);
    await check(page);
  } finally {
    await page.close();
  }
};
const boxOf = (page: Page, value: string): Locator =>
  page.getByRole("checkbox", { name: `${value}, sent as ` });
const output = (page: Page): Promise<string> =>
  page.locator("#output").inputValue();

test(
  "each typed value has a box of its own, not ticked, whose name says what is sent and where",
  { skip },
  async () => {
    await withPanel(fileOf(TYPED), async (page) => {
      assert.deepEqual(await page.locator("#typed li").allInnerTexts(), [
        'Boardroom, sent as Boardroom qadaddy-…: step 1 body .name, step 2 query "name"',
        "Conference-Room-42, sent as Conference-Room-42 qadaddy-…: step 1 body .code",
        "jane@example.com, sent as jane+qadaddy-…@example.com: step 1 body .owner",
      ]);
      assert.equal(await page.locator("#typed input:checked").count(), 0);
      assert.equal(await boxOf(page, "Boardroom").count(), 1);
      assert.equal(await shownText(page.locator("#typed-note")), "");
      assert.doesNotMatch(await output(page), /ENDING/u);
    });
  }
);

test(
  "a tick with the keyboard changes the script and keeps the focus, and without it the script is the one of before",
  { skip },
  async () => {
    await withPanel(fileOf(TYPED), async (page) => {
      for (const language of ["typescript", "bash", "playwright"]) {
        await page.check(`input[name="language"][value="${language}"]`);
        const plain = await output(page);

        await boxOf(page, "Boardroom").focus();
        await page.keyboard.press("Space");

        assert.match(await output(page), /Boardroom \$\{ENDING\}/u, language);
        assert.ok(
          await boxOf(page, "Boardroom").evaluate(
            (box) => box === document.activeElement
          ),
          "the focus stays on the box"
        );
        await page.keyboard.press("Space");
        assert.equal(await output(page), plain, language);
      }
    });
  }
);

test("the browser test does not follow a tick", { skip }, async () => {
  await withPanel(fileOf(TYPED), async (page) => {
    await page.check('input[name="language"][value="browser"]');
    const plain = await output(page);
    await boxOf(page, "Boardroom").check();

    assert.equal(await output(page), plain);
    assert.match(
      await shownText(page.locator("body")),
      /The browser test does not follow the ticks/u
    );
  });
});

test(
  "a tick is in the saved file, and is there again when that is opened",
  { skip },
  async () => {
    await withPanel(fileOf(TYPED), async (page) => {
      await boxOf(page, "jane@example.com").check();
      const script = await output(page);
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        page.getByRole("button", { name: "Save", exact: true }).click(),
      ]);
      const text = readFileSync(await download.path(), "utf-8");
      assert.deepEqual(get(parse(text), "log", "_QADaddy", "uniqueValues"), [
        "jane@example.com",
      ]);

      await page.getByRole("button", { name: "Clear" }).click();
      await open(page, fileOf(TYPED));
      assert.equal(await page.locator("#typed input:checked").count(), 0);

      await open(page, text);
      assert.ok(await boxOf(page, "jane@example.com").isChecked());
      assert.equal(await page.locator("#typed input:checked").count(), 1);
      assert.equal(await output(page), script);
    });
  }
);

test(
  "Clear takes the ticks away, so a new recording begins without one",
  { skip },
  async () => {
    await withPanel(fileOf(TYPED), async (page) => {
      await boxOf(page, "Boardroom").check();
      await page.getByRole("button", { name: "Clear" }).click();

      assert.match(
        await shownText(page.locator("#typed")),
        /No typed values found/u
      );
    });
  }
);

test(
  "a ticked value is no longer called hard-coded, because it is new in each run",
  { skip },
  async () => {
    await withPanel(fileOf(TYPED), async (page) => {
      const hardCoded = page.locator("#unlinked li");
      assert.match(await shownText(hardCoded), /Stays hard-coded/u);

      await boxOf(page, "Conference-Room-42").check();
      assert.equal(await hardCoded.count(), 0);
    });
  }
);

test(
  "without recorded clicks the panel says that the list is a guess",
  { skip },
  async () => {
    await withPanel(fileOf([]), async (page) => {
      assert.match(await shownText(page.locator("#typed-note")), /a guess/u);
      assert.equal(await boxOf(page, "by the page").count(), 1);
    });
  }
);

// The panel in a real page: the mark "Use as clean-up" on a recorded DELETE, and what it does to the script and to the file.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";

import { chromium } from "playwright-core";
import type { Browser, Locator, Page } from "playwright-core";

import type { Entry } from "../../extension/lib/types.ts";
import { recordingOf, save } from "../../extension/test/action-events.ts";
import { CHAIN, OLD, ROOM } from "../../extension/test/clean-up-shared.ts";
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

/** The chain, and a DELETE of the room that was there before it. */
const ENTRIES = [...CHAIN, call(7, "DELETE", `/rooms/${OLD}`)];
const fileOf = (cleanUp: string[] = [], entries: Entry[] = ENTRIES): string =>
  save({ ...recordingOf(entries, {}), cleanUp }).text;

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
const boxOf = (page: Page, number: number): Locator =>
  page.getByRole("checkbox", {
    name: `Use as clean-up, step ${number}`,
    exact: true,
  });
const stepOf = (page: Page, number: number): Promise<string> =>
  shownText(page.locator("#steps > li").nth(number - 1));
const output = (page: Page): Promise<string> =>
  page.locator("#output").inputValue();
const choose = (page: Page, language: string): Promise<void> =>
  page.check(`input[name="language"][value="${language}"]`);

test(
  "only a DELETE has the box, it is not ticked, and one that cannot be used says why",
  { skip },
  async () => {
    await withPanel(fileOf(), async (page) => {
      assert.equal(await page.locator("#steps input").count(), 3);
      assert.equal(await page.locator("#steps input:checked").count(), 0);

      assert.ok(await boxOf(page, 6).isEnabled());
      assert.ok(await boxOf(page, 5).isDisabled());
      assert.match(
        await stepOf(page, 5),
        /Cannot be used as clean-up: step 6 deletes what it belongs to\. Use that one as clean-up first\./u
      );
      assert.ok(await boxOf(page, 7).isDisabled());
      assert.match(await stepOf(page, 7), /Cannot be used as clean-up: /u);
      const described = await boxOf(page, 7).getAttribute("aria-describedby");
      assert.match(
        await shownText(page.locator(`#${described}`)),
        /Cannot be used as clean-up: /u
      );
    });
  }
);

test(
  "a mark with the keyboard changes the three scripts and keeps the focus, and without it the script is the one of before",
  { skip },
  async () => {
    await withPanel(fileOf(), async (page) => {
      for (const [language, wanted] of [
        ["typescript", /\} finally \{/u],
        ["bash", /^trap finish EXIT$/mu],
        ["playwright", /test\.afterEach\('Clean-up'/u],
      ] as const) {
        await choose(page, language);
        const plain = await output(page);
        await boxOf(page, 6).focus();
        await page.keyboard.press("Space");

        assert.match(await output(page), wanted, language);
        assert.match(await stepOf(page, 6), /Runs after the last step/u);
        assert.ok(
          await boxOf(page, 6).evaluate(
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

test(
  "a mark that loses its link has no effect, the panel says so, and with the link it has one again",
  { skip },
  async () => {
    await withPanel(fileOf(), async (page) => {
      await boxOf(page, 6).check();
      const script = await output(page);
      const link = page.getByRole("checkbox", { name: /^step 6 URL path/u });
      await link.uncheck();

      assert.ok(await boxOf(page, 6).isChecked());
      assert.ok(await boxOf(page, 6).isEnabled());
      assert.match(
        await stepOf(page, 6),
        /The mark has no effect: the link of an id in its address is unticked/u
      );
      assert.doesNotMatch(await output(page), /finally/u);
      const unlinked = await output(page);
      assert.ok(unlinked.includes(`/rooms/${ROOM}`));

      await link.check();
      assert.equal(await output(page), script);
    });
  }
);

test(
  "a DELETE whose answer gives a later step its cookie cannot be ticked, and a mark in a file has no effect and says why",
  { skip },
  async () => {
    const room = `/rooms/${ROOM}`;
    const entries = [
      call(1, "POST", "/rooms", {
        body: {},
        status: 201,
        response: { id: ROOM },
        responseHeaders: { "Set-Cookie": "sid=marker-1; Path=/" },
      }),
      call(2, "DELETE", room, {
        headers: { Cookie: "sid=marker-1" },
        responseHeaders: { "Set-Cookie": "sid=marker-2; Path=/" },
      }),
      call(3, "GET", "/profile", { headers: { Cookie: "sid=marker-2" } }),
    ];
    const why = "step 3 sends a cookie that its answer set\\.";
    await withPanel(fileOf([], entries), async (page) => {
      const plain = await output(page);
      assert.ok(await boxOf(page, 2).isDisabled());
      assert.match(
        await stepOf(page, 2),
        new RegExp(`Cannot be used as clean-up: ${why}`, "u")
      );

      await open(page, fileOf(["1:DELETE"], entries));
      assert.ok(await boxOf(page, 2).isChecked());
      assert.match(
        await stepOf(page, 2),
        new RegExp(`The mark has no effect: ${why}`, "u")
      );
      assert.equal(await output(page), plain);
    });
  }
);

test(
  "a mark stays on its step when another request is removed or hidden",
  { skip },
  async () => {
    await withPanel(fileOf(["4:DELETE", "5:DELETE"]), async (page) => {
      await page.getByRole("button", { name: "Remove step 1" }).click();
      assert.ok(await boxOf(page, 4).isChecked());
      assert.ok(await boxOf(page, 5).isChecked());
      assert.ok(!(await boxOf(page, 6).isChecked()));
      assert.match(await output(page), /Steps 4 and 5 are the clean-up/u);

      // Without the step that makes the room, the mark has no effect.
      await page.getByRole("button", { name: "Remove step 1" }).click();
      assert.match(await stepOf(page, 4), /The mark has no effect: /u);
    });
  }
);

test(
  "the browser test and the refusal test do not follow the marks, and the panel says so",
  { skip },
  async () => {
    await withPanel(fileOf(), async (page) => {
      const note = page.locator("#clean-up-note");
      for (const language of ["browser", "refusals"]) {
        await choose(page, language);
        const plain = await output(page);
        assert.doesNotMatch(await shownText(note), /do not count/u);
        await boxOf(page, 6).check();

        assert.equal(await output(page), plain, language);
        assert.match(
          await shownText(note),
          /The marks for clean-up do not count in this output/u
        );
        await boxOf(page, 6).uncheck();
      }
    });
  }
);

test(
  "a mark is in the saved file and is there again when that is opened, and Clear takes it away",
  { skip },
  async () => {
    await withPanel(fileOf(), async (page) => {
      await boxOf(page, 6).check();
      await boxOf(page, 5).check();
      const script = await output(page);
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        page.getByRole("button", { name: "Save", exact: true }).click(),
      ]);
      const text = readFileSync(await download.path(), "utf-8");
      assert.deepEqual(get(parse(text), "log", "_QADaddy", "cleanUp"), [
        "4:DELETE",
        "5:DELETE",
      ]);

      await page.getByRole("button", { name: "Clear" }).click();
      await open(page, fileOf());
      assert.equal(await page.locator("#steps input:checked").count(), 0);

      await open(page, text);
      assert.equal(await page.locator("#steps input:checked").count(), 2);
      assert.equal(await output(page), script);
    });
  }
);

test("a wrong mark in a file is ignored", { skip }, async () => {
  const wrong = ["1:POST", "0:DELETE", "99:DELETE", "x", ""];
  await withPanel(fileOf(), async (page) => {
    const plain = await output(page);
    const text = fileOf().replace(
      '"untickedLinks"',
      `"cleanUp":${JSON.stringify(wrong)},"untickedLinks"`
    );
    await open(page, text);
    assert.equal(await page.locator("#steps input:checked").count(), 0);
    assert.equal(await output(page), plain);
  });
});

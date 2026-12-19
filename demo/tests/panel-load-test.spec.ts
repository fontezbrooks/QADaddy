// The panel in a real page: the load test as one of the outputs.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { chromium } from "playwright-core";
import type { Browser } from "playwright-core";

import { recordingOf, save } from "../../extension/test/action-events.ts";
import {
  CLEAN_UP,
  PASSWORD,
  SHOP,
  loadScript,
} from "../../extension/test/k6-shared.ts";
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

test(
  "Load test (k6) shows the script, its command and a warning, and never a secret, also when the secrets are shown",
  { skip },
  async () => {
    const page = await browser.newPage();
    try {
      const cleanUp = CLEAN_UP.map((number) => `${number - 1}:DELETE`);
      const { text } = save(
        { ...recordingOf(SHOP, {}), cleanUp },
        {
          redact: false,
        }
      );
      await page.addInitScript(FAKE_CHROME);
      await page.goto(`${extension.base}/panel.html`);
      await page.fill("#origins", "");
      await page.locator("#file").setInputFiles({
        name: "saved.har.json",
        mimeType: "application/json",
        buffer: Buffer.from(text),
      });
      await page.getByText("Opened saved.har.json.").waitFor();
      const note = page.locator("#output-note");
      assert.equal(await shownText(note), "");

      await page.getByLabel("Redact secrets").uncheck();
      const shown = await page.inputValue("#output");
      assert.ok(shown.includes(PASSWORD));
      await page.getByRole("radio", { name: "Load test (k6)" }).check();

      const script = await page.inputValue("#output");
      assert.equal(script, loadScript(SHOP, { cleanUp: CLEAN_UP }));
      assert.ok(!script.includes(PASSWORD));
      assert.equal(
        await shownText(page.locator("#run")),
        "Save as load.ts and run with k6 2.0 or newer: QADADDY_PASSWORD='...' QADADDY_LOAD_HOST='...' k6 run load.ts"
      );
      assert.match(await shownText(note), /use a test system only/u);
    } finally {
      await page.close();
    }
  }
);

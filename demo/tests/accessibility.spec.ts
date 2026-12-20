// `qadaddy run --browser --accessibility` with the real Playwright and the real axe on the demo site: the clicks are recorded in a real
// Chromium, and each run makes new records. How a place is named is in accessibility-pages.spec.ts. Run alone:
//   node --test tests/accessibility.spec.ts

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { chromium } from "playwright-core";
import type { Browser, Page } from "playwright-core";

import { there } from "../../extension/test/helpers.ts";
import {
  ACCEPT,
  check,
  knownIn,
  knownText,
  newIn,
} from "./accessibility-shared.ts";
import { PASSWORD, create, signIn, until, withPage } from "./clicks-page.ts";
import { executablePath, serveExtension, skip } from "./panel-page.ts";
import { changedSite } from "./proxy.ts";
import type { Proxy } from "./proxy.ts";
import { build, start } from "./site.ts";
import type { Site } from "./site.ts";
import { projectWith } from "./visual-shared.ts";

// how often a run that must be green each time is repeated
const TIMES = Number(process.env.ACCESSIBILITY_TIMES ?? 3);

let dir: string;
let extension: Site;
let browser: Browser;
let sites = 0;
const newSite = (): Promise<Site> => {
  sites += 1;
  return start(path.join(dir, `${sites}.db`), { AUTH_RATE_LIMIT: "off" });
};

before(async () => {
  if (skip) {
    return;
  }
  dir = mkdtempSync(path.join(tmpdir(), "qadaddy-accessibility-demo-"));
  if (!process.env.SKIP_BUILD) {
    build();
  }
  [extension, browser] = await Promise.all([
    serveExtension(),
    chromium.launch({ executablePath }),
  ]);
});
after(async () => {
  await browser?.close();
  await extension?.stop();
  if (dir) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const makeRoom = async (page: Page): Promise<void> => {
  await create(page, "Lobby clock", "Create asset");
  await create(page, "Boardroom", "Create room");
  await page
    .locator("li.card", { hasText: "Boardroom" })
    .getByRole("button", { name: "Add", exact: true })
    .click();
  await page.getByText("Added to Boardroom").waitFor();
};
/** What the panel saves of a sign-in on `base` and of a new asset in a new room after it. */
const record = async ({ base }: Site): Promise<string> => {
  let text: string | undefined;
  await withPage(
    { browser, extension },
    `${base}/sign-in`,
    async ({ page, panel, begin, toggle, save }) => {
      await begin();
      await signIn(page);
      await makeRoom(page);
      // the last calls reach the panel
      await sleep(500);
      await toggle();
      await until(() => panel.locator("#save").isEnabled(), "the last click");
      text = await save();
    }
  );
  return there<string | undefined>(text, "the saved file");
};
/** The demo site with `added` on each page, beside what the site itself shows. */
const withAdded = (site: Site, added: () => string): Promise<Proxy> =>
  changedSite(
    site,
    (_, json) => json,
    undefined,
    (page) =>
      page.replace(
        "</head>",
        `<script>addEventListener("load", () => setTimeout(() => document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(added())})))</script></head>`
      )
  );
const env = { QADADDY_PASSWORD: PASSWORD };

test(
  "the demo site has no problem that axe finds: green on the first run and on each later one, and no file is written",
  { skip },
  async () => {
    const site = await newSite();
    try {
      const folder = projectWith(dir, { rooms: await record(site) });

      for (let run = 1; run <= TIMES; run += 1) {
        const { code, stdout } = await check(folder, site, [], env);

        assert.equal(code, 0, stdout);
        assert.doesNotMatch(stdout, /New accessibility problems/u);
      }
      assert.equal(knownText(folder), null);
    } finally {
      await site.stop();
    }
  }
);

test(
  "a field without a label is red, accepted it stays green while the lists grow with each run, and a second problem is the only new one",
  { skip },
  async () => {
    let added = '<form><input name="note"></form>';
    const site = await newSite();
    const changed = await withAdded(site, () => added);
    try {
      const folder = projectWith(dir, { rooms: await record(site) });

      const first = await check(folder, changed, [], env);
      const accepted = await check(folder, changed, [ACCEPT], env);
      const known = knownText(folder);
      const codes: unknown[] = [];
      for (let run = 1; run <= TIMES; run += 1) {
        const { code } = await check(folder, changed, [], env);
        codes.push(code);
      }
      added += '<button type="button"></button>';
      const second = await check(folder, changed, [], env);

      assert.equal(first.code, 1);
      assert.ok(
        newIn(first).some(([, rule]) => rule === "label"),
        first.stdout
      );
      assert.equal(accepted.code, 0, accepted.stdout);
      assert.deepEqual(
        codes,
        Array.from({ length: TIMES }, () => 0)
      );
      assert.deepEqual(
        [...new Set(newIn(second).map(([, rule]) => rule))],
        ["button-name"]
      );
      assert.equal(knownText(folder), known);
      assert.ok(
        knownIn(folder).some((problem) => problem.includes("form input")),
        String(known)
      );
      const printed = JSON.stringify([first, accepted, second, known]);
      for (const secret of [PASSWORD, "demo@example.com", "Boardroom"]) {
        assert.ok(!printed.includes(secret), secret);
      }
    } finally {
      await changed.stop();
      await site.stop();
    }
  }
);

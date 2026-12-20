// `qadaddy run --browser --visual` with the real Playwright on the demo site: the clicks are recorded in a real Chromium, and each run
// makes new records. What is covered and what is a difference is in visual-pages.spec.ts. Run alone:
//   node --test tests/visual.spec.ts

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { chromium } from "playwright-core";
import type { Browser, Page } from "playwright-core";

import { there } from "../../extension/test/helpers.ts";
import { PASSWORD, create, signIn, until, withPage } from "./clicks-page.ts";
import { executablePath, serveExtension, skip } from "./panel-page.ts";
import { build, start } from "./site.ts";
import type { Site } from "./site.ts";
import { UPDATE, picturesOf, projectWith, runVisual } from "./visual-shared.ts";
import type { Ended } from "./visual-shared.ts";

const ON = `chromium-${process.platform}.png`;
const PAGES = [`01-sign-in-${ON}`, `02-home-end-${ON}`];
// how often a run that must look the same each time is repeated
const TIMES = Number(process.env.VISUAL_TIMES ?? 3);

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
  dir = mkdtempSync(path.join(tmpdir(), "qadaddy-visual-demo-"));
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

/** What the panel saves of a sign-in on `site` and of `use` after it. */
const record = async (
  site: Site,
  use: (page: Page) => Promise<void>
): Promise<string> => {
  let text: string | undefined;
  await withPage(
    { browser, extension },
    `${site.base}/sign-in`,
    async ({ page, panel, begin, toggle, save }) => {
      await begin();
      await signIn(page);
      await use(page);
      // the last calls reach the panel
      await sleep(500);
      await toggle();
      await until(() => panel.locator("#save").isEnabled(), "the last click");
      text = await save();
    }
  );
  return there<string | undefined>(text, "the saved file");
};
const runOn = (
  { base }: Site,
  folder: string,
  more: string[] = []
): Promise<Ended> =>
  runVisual(folder, ["rooms.har.json", ...more], {
    QADADDY_PASSWORD: PASSWORD,
    BASE_URL: base,
  });
/** Runs on a new site each time, and gives the codes. */
const runsOnNewSites = async (
  folder: string,
  times: number
): Promise<unknown[]> => {
  const codes: unknown[] = [];
  for (let run = 1; run <= times; run += 1) {
    const site = await newSite();
    try {
      const { code, stdout } = await runOn(site, folder);
      codes.push(code);
      assert.ok(!stdout.includes(PASSWORD));
    } finally {
      await site.stop();
    }
  }
  return codes;
};

const makeRoom = async (page: Page): Promise<void> => {
  await create(page, "Lobby clock", "Create asset");
  await create(page, "Boardroom", "Create room");
  await page
    .locator("li.card", { hasText: "Boardroom" })
    .getByRole("button", { name: "Add", exact: true })
    .click();
  await page.getByText("Added to Boardroom").waitFor();
};

test(
  "the first run makes a picture of each page and is red, and each later run on an empty test system is green with new ids",
  { skip },
  async () => {
    const site = await newSite();
    try {
      const folder = projectWith(dir, { rooms: await record(site, makeRoom) });

      const [first] = await runsOnNewSites(folder, 1);
      const made = picturesOf(folder, "rooms");
      const later = await runsOnNewSites(folder, TIMES);

      assert.equal(first, 1);
      assert.deepEqual(Object.keys(made).toSorted(), PAGES);
      assert.deepEqual(
        later,
        Array.from({ length: TIMES }, () => 0)
      );
      assert.deepEqual(picturesOf(folder, "rooms"), made);
    } finally {
      await site.stop();
    }
  }
);

test(
  "on a test system that keeps its records, a recording that deletes what it made looks the same each time",
  { skip },
  async () => {
    const site = await newSite();
    try {
      const folder = projectWith(dir, {
        rooms: await record(site, async (page) => {
          await create(page, "Boardroom", "Create room");
          await page.getByRole("button", { name: "Delete room" }).click();
          await page.getByText("Deleted Boardroom").waitFor();
        }),
      });

      const first = await runOn(site, folder);
      const codes: unknown[] = [];
      for (let run = 1; run <= TIMES; run += 1) {
        const { code } = await runOn(site, folder);
        codes.push(code);
      }

      assert.equal(first.code, 1, first.stdout);
      assert.deepEqual(
        codes,
        Array.from({ length: TIMES }, () => 0)
      );
    } finally {
      await site.stop();
    }
  }
);

test(
  "a list that grows with each run is a difference, until cover.css hides it",
  { skip },
  async () => {
    const site = await newSite();
    try {
      const folder = projectWith(dir, { rooms: await record(site, makeRoom) });
      const first = await runOn(site, folder);
      const grown = await runOn(site, folder);
      writeFileSync(
        path.join(folder, "rooms.har.json-pictures/cover.css"),
        ".columns ul { display: none }"
      );
      const accepted = await runOn(site, folder, UPDATE);
      const codes: unknown[] = [];
      for (let run = 1; run <= TIMES; run += 1) {
        const { code } = await runOn(site, folder);
        codes.push(code);
      }

      assert.deepEqual([first.code, grown.code, accepted.code], [1, 1, 0]);
      assert.match(grown.stderr, /^qadaddy: 1 picture looks different\. /u);
      assert.deepEqual(
        codes,
        Array.from({ length: TIMES }, () => 0)
      );
    } finally {
      await site.stop();
    }
  }
);

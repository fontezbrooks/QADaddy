// The page of the demo site in a browser: what it asks the API, and in which order. The recordings are made from it.

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { after, before, test } from "node:test";

import { chromium } from "playwright-core";
import type { Browser, Page } from "playwright-core";

import { removeAfter } from "../../extension/test/helpers.ts";
import { create, signIn } from "./clicks-page.ts";
import { executablePath, shownText, skip } from "./panel-page.ts";
import { build, start } from "./site.ts";
import type { Site } from "./site.ts";

let dir: string;
let app: Site;
let browser: Browser;

before(async () => {
  if (skip) {
    return;
  }
  dir = mkdtempSync(nodePath.join(tmpdir(), "qadaddy-dashboard-"));
  if (!process.env.SKIP_BUILD) {
    build();
  }
  [app, browser] = await Promise.all([
    start(nodePath.join(dir, "dashboard.db"), { AUTH_RATE_LIMIT: "off" }),
    chromium.launch({ executablePath }),
  ]);
});

after(() =>
  removeAfter(dir, async () => {
    await browser?.close();
    await app?.stop();
  })
);

/** The API calls of `page` from now on: "> POST /api/rooms" when one is sent, "< POST /api/rooms" when its answer is there. */
const callsOf = (page: Page): string[] => {
  const calls: string[] = [];
  const note = (sign: string, method: string, url: string): void => {
    const { pathname } = new URL(url);
    if (pathname.startsWith("/api/")) {
      calls.push(`${sign} ${method} ${pathname}`);
    }
  };
  page.on("request", (request) => note(">", request.method(), request.url()));
  page.on("requestfinished", (request) =>
    note("<", request.method(), request.url())
  );
  return calls;
};

test(
  '"Add all" puts the assets into the room one after the other, in the order of the list',
  { skip },
  async () => {
    const page = await browser.newPage();
    try {
      await page.goto(`${app.base}/sign-in`);
      await signIn(page);
      await create(page, "First clock", "Create asset");
      await create(page, "Second clock", "Create asset");
      await create(page, "Third clock", "Create asset");
      await create(page, "Boardroom", "Create room");
      const calls = callsOf(page);

      await page.getByRole("button", { name: "Add all" }).click();
      await page.getByText("Added 3 assets to Boardroom").waitFor();

      const writes = calls.filter((call) => call.includes("POST"));
      const path = writes[0]?.slice(2);
      assert.match(path ?? "", /^POST \/api\/rooms\/[^/]+\/assets$/u);
      assert.deepEqual(
        writes,
        [1, 2, 3].flatMap(() => [`> ${path}`, `< ${path}`])
      );
      const names = await page
        .getByRole("listitem")
        .filter({ hasText: "Boardroom" })
        .getByRole("listitem")
        .allInnerTexts();
      assert.deepEqual(
        names.map((name) => /\w+ clock/u.exec(name)?.[0]),
        ["First clock", "Second clock", "Third clock"]
      );
    } finally {
      await page.close();
    }
  }
);

test(
  "the page asks for both lists once when it opens, and says so when one of them fails",
  { skip },
  async () => {
    const page = await browser.newPage();
    try {
      await page.goto(`${app.base}/sign-in`);
      await signIn(page);
      await page.getByRole("heading", { name: "Assets and Rooms" }).waitFor();
      const calls = callsOf(page);
      await page.route("**/api/rooms", (route) =>
        route.fulfill({ status: 500, json: { error: "The list is broken" } })
      );

      await page.reload();
      await page.getByText("The list is broken").waitFor();

      assert.match(
        await shownText(page.getByRole("status")),
        /The list is broken/u
      );
      assert.deepEqual(
        calls.filter((call) => call.startsWith(">")).toSorted(),
        ["> GET /api/assets", "> GET /api/rooms"]
      );
    } finally {
      await page.close();
    }
  }
);

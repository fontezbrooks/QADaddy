// The Playwright of the project in which the command runs: the tool brings none of its own. It is found from the package.json of the current
// folder, and its own types are not here.

import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import nodePath from "node:path";

import { messageOf } from "./errors.ts";
import type { Chromium } from "./sign-in.ts";

export const projectRequire = createRequire(
  nodePath.join(process.cwd(), "package.json")
);

export const findPlaywright = (): string => {
  try {
    return projectRequire.resolve("@playwright/test/cli");
  } catch {
    throw new Error(
      "@playwright/test is not installed here. Run: npm install -D @playwright/test"
    );
  }
};

/** What is used of Playwright itself. */
interface Playwright {
  chromium: Chromium;
}

/** The Chromium of the project's Playwright. */
export const chromiumOf = (): Chromium => {
  const { chromium }: Playwright = projectRequire("@playwright/test");
  return chromium;
};

/** Whether Playwright has no browser to start. Only a start tells for sure. What else is wrong with it, Playwright says itself. */
const lacksBrowser = async (isHeaded: boolean): Promise<boolean> => {
  const chromium = chromiumOf();
  // another program than the one without a window
  if (isHeaded) {
    return !existsSync(chromium.executablePath());
  }
  try {
    const browser = await chromium.launch();
    await browser.close();
    return false;
  } catch (error) {
    return messageOf(error).includes("Executable doesn't exist");
  }
};

export const checkBrowser = async (options: string[]): Promise<void> => {
  // another one than Chromium
  if (options.some((option) => /^--browser(?:=|$)/u.test(option))) {
    return;
  }
  if (
    await lacksBrowser(
      options.some((option) => /^--(?:headed|ui|debug)\b/u.test(option))
    )
  ) {
    throw new Error(
      "The browser of Playwright is not installed. Run: npx playwright install chromium"
    );
  }
};

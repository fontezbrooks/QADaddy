// The end of a picture: whatever happens in that moment, the test goes on and the page has its own text again. The helper that the written
// test brings with it runs here by itself, with a real browser and a comparison that does as a test says. What it messages to the page can
// be held back, so that the order is certain. Run alone:
//   node --test tests/visual-end.spec.ts

import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { pathToFileURL } from "node:url";

import { chromium } from "playwright-core";
import type { Browser, JSHandle, Page } from "playwright-core";

import { PICTURES } from "../../extension/lib/browser-pictures.ts";
import { removeAfter } from "../../extension/test/helpers.ts";
import { executablePath, skip } from "./panel-page.ts";

const SECRET = "plain words";
const LIMIT_MS = 5000;

interface Helper {
  compareWith: (compare: () => Promise<void>) => void;
  watchPictures: (page: Page, given: string[]) => unknown;
  look: (pictures: unknown, name: string) => Promise<void>;
}
let dir: string;
let helper: Helper;
let browser: Browser;
before(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "qadaddy-visual-end-"));
  if (skip !== false) {
    return;
  }
  const file = path.join(dir, "helper.ts");
  writeFileSync(
    file,
    [
      "let compare: () => Promise<void>;",
      "const expect = { soft: (_page: unknown) => ({ toHaveScreenshot: (..._given: unknown[]) => compare() }) };",
      "export const compareWith = (other: () => Promise<void>) => { compare = other; };",
      ...PICTURES,
      "export { look, watchPictures };",
    ].join("\n")
  );
  helper = await import(pathToFileURL(file).href);
  browser = await chromium.launch({ executablePath });
});
after(() => removeAfter(dir, () => browser?.close()));

const PAGE = `<!doctype html><p id="room">Room of ${SECRET}</p><p id="late">-</p><iframe srcdoc="<p>Frame of ${SECRET}</p>"></iframe>`;
const textsOf = (page: Page): Promise<(string | null)[]> =>
  page.locator("#room, #late").allTextContents();

/** Takes a picture of the page while `compare` runs as the comparison. Gives "over", the error, or "waits" when it does not come to an end. */
const endOf = async (
  page: Page,
  compare: () => Promise<void>,
  shown = page
): Promise<string> => {
  helper.compareWith(compare);
  const look = async (): Promise<string> => {
    try {
      await helper.look(helper.watchPictures(shown, [SECRET]), "01-home.png");
      return "over";
    } catch (error) {
      return String(error);
    }
  };
  const { promise: limit, resolve } = Promise.withResolvers<string>();
  const timer = setTimeout(resolve, LIMIT_MS, "waits");
  try {
    return await Promise.race([limit, look()]);
  } finally {
    clearTimeout(timer);
  }
};

/**
 * The page, but the message `name` to what runs in it waits from its `nth` time on until the clean-up is done. `isHeld` is there once it
 * waits.
 */
const heldBack = (
  page: Page,
  name: "next" | "take",
  nth: number
): { shown: Page; isHeld: Promise<boolean> } => {
  const held = Promise.withResolvers<boolean>();
  const cleaned = Promise.withResolvers<boolean>();
  let times = 0;
  const holding = (handle: JSHandle): JSHandle =>
    new Proxy(handle, {
      get: (target, key) =>
        key === "evaluate"
          ? async (run: () => unknown, given: unknown) => {
              const [message = ""] =
                /next|take|undo/u.exec(run.toString()) ?? [];
              times += message === name ? 1 : 0;
              if (message === name && times >= nth) {
                held.resolve(true);
                await cleaned.promise;
              }
              try {
                return await target.evaluate(run, given);
              } finally {
                if (message === "undo") {
                  cleaned.resolve(true);
                }
              }
            }
          : Reflect.get(target, key),
    });
  const frame = page.mainFrame();
  const shownFrame = new Proxy(frame, {
    get: (target, key) => {
      const value: unknown = Reflect.get(target, key);
      if (key === "evaluateHandle") {
        return async (run: () => unknown, given: unknown) =>
          holding(await target.evaluateHandle(run, given));
      }
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const shown = new Proxy(page, {
    get: (target, key) => {
      const value: unknown = Reflect.get(target, key);
      if (key === "mainFrame") {
        return () => shownFrame;
      }
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { shown, isHeld: held.promise };
};

const setLate = (page: Page, text: string): Promise<void> =>
  page.evaluate((now) => {
    document.querySelector("#late")?.replaceChildren(now);
  }, text);
for (const [name, nth, when] of [
  ["take", 2, "before its covered text is there"],
  ["next", 3, "right after its covered text was there"],
] as const) {
  test(
    `a text that comes while the picture ends, and the clean-up runs ${when}: the test goes on, and the page has its own text`,
    { skip },
    async () => {
      const page = await browser.newPage();
      try {
        await page.setContent(PAGE);
        const { shown, isHeld } = heldBack(page, name, nth);

        const end = await endOf(
          page,
          async () => {
            await setLate(page, `Late ${SECRET}`);
            await isHeld;
          },
          shown
        );

        const texts = await textsOf(page);
        assert.deepEqual(
          [end, texts],
          ["over", [`Room of ${SECRET}`, `Late ${SECRET}`]]
        );
      } finally {
        await page.close();
      }
    }
  );
}

test(
  "after the picture nothing is covered any more, also not what comes then",
  { skip },
  async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(PAGE);
      let during: unknown;
      const end = await endOf(page, async () => {
        during = await textsOf(page);
      });
      await setLate(page, `Later ${SECRET}`);
      // So that the browser draws the page.
      await page.screenshot();

      assert.equal(end, "over");
      assert.deepEqual(during, ["Room of xxxxxxxx", "-"]);
      assert.deepEqual(await textsOf(page), [
        `Room of ${SECRET}`,
        `Later ${SECRET}`,
      ]);
    } finally {
      await page.close();
    }
  }
);

test(
  "the comparison throws, a frame goes away, or the page moves on, closes or crashes: the test goes on",
  { skip },
  async () => {
    for (const [what, happens, expected] of [
      [
        "throws",
        () => Promise.reject(new Error("no comparison")),
        "Error: no comparison",
      ],
      [
        "a frame goes away",
        (page: Page) =>
          page.evaluate(() => document.querySelector("iframe")?.remove()),
        "over",
      ],
      [
        "a frame moves on",
        async (page: Page) => {
          await page.frames()[1]?.goto("about:blank");
        },
        "over",
      ],
      [
        "moves on",
        async (page: Page) => {
          await page.goto("about:blank");
        },
        "over",
      ],
      ["closes", (page: Page) => page.close(), "over"],
      [
        "crashes",
        async (page: Page) => {
          const crash = page.waitForEvent("crash");
          page.goto("chrome://crash").catch(() => {});
          await crash;
        },
        "over",
      ],
    ] as const) {
      const page = await browser.newPage();
      try {
        await page.setContent(PAGE);

        const end = await endOf(page, () => happens(page));

        assert.equal(end, expected, what);
        if (what === "throws" || what.startsWith("a frame")) {
          assert.deepEqual(await textsOf(page), [`Room of ${SECRET}`, "-"]);
        }
      } finally {
        await page.close();
      }
    }
  }
);

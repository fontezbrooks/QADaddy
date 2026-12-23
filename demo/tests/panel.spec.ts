// The extension's panel in a real Chromium: panel.html is served as it is, with a stand-in for
// chrome.devtools that hands it recorded entries. Checks what a user sees and what a screen reader
// is given for a step the script leaves out. It lives here because it needs playwright-core.
// Skipped when there is no Chromium: see panel-page.ts. Recording clicks is in clicks.spec.ts.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test, before, after } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { chromium } from "playwright-core";
import type { Browser, Page } from "playwright-core";

import type { Entry } from "../../extension/lib/types.ts";
import { entriesIn, itemAt, there } from "../../extension/test/helpers.ts";
import {
  FIXTURES_DIR,
  executablePath,
  serveExtension,
  skip,
  shownText,
} from "./panel-page.ts";
import {
  ORIGIN,
  FAKE_CHROME,
  entry,
  API,
  STATS,
  at,
  ELSEWHERE,
} from "./panel-shared.ts";
import type { Site } from "./site.ts";

declare global {
  interface Window {
    /** Gives the panel the answer of the call that the test held back. */
    __late: () => void;
    /** What Chrome's log of the open page holds when Start is pressed, see FAKE_CHROME. */
    __earlier: unknown;
  }
}

const FIXTURE = path.join(FIXTURES_DIR, "demo-action-chain.har.json");
// A Server Action whose answer holds an id that the next JSON call sends.
const BLOCKED_CHAIN = [
  entry("POST", "/api/projects", { text: '{"id":"project-77aa01bc"}' }, 1),
  entry(
    "POST",
    "/",
    {
      headers: [{ name: "next-action", value: "abc" }],
      mimeType: "text/x-component",
      text: '0:{"a":"$@1"}\n1:{"id":"thing-4f9a2c7e11"}\n',
    },
    2
  ),
  entry("GET", "/api/things/thing-4f9a2c7e11", {}, 3),
];

// The time of a panel whose clock stands still, and how far it may move before it stops.
const CLOCK_START = Date.parse("2026-12-14T18:01:00.000Z");
const MINUTE = 60_000;
// Longer than any timer of the panel after Stop: it draws calls that came in a burst 100 ms later (RENDER_DELAY_MS).
const SECOND = 1000;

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

/**
 * Opens the panel, records `entries` as the extension would receive them, and stops. With `isTimeStopped`, the panel's
 * time stands still once it is open, and its timers fire only through `page.clock`.
 */
const record = async (
  entries: Entry[],
  { isTimeStopped = false } = {}
): Promise<Page> => {
  const page = await browser.newPage();
  await page.addInitScript(FAKE_CHROME);
  if (isTimeStopped) {
    await page.clock.install({ time: CLOCK_START });
  }
  await page.goto(`${extension.base}/panel.html`);
  if (isTimeStopped) {
    await page.clock.pauseAt(CLOCK_START + MINUTE);
  }
  await page.click("#toggle");
  await page.evaluate((recorded) => {
    for (const item of recorded) {
      window.__deliver({
        ...item,
        getContent: (done) =>
          done(item.response?.content?.text, item.response?.content?.encoding),
      });
    }
  }, entries);
  await page.click("#toggle");
  return page;
};

test(
  "Start also takes the calls the open page made before it, while it loaded, and not the page itself",
  { skip },
  async () => {
    const page = await browser.newPage();
    await page.addInitScript(FAKE_CHROME);
    await page.goto(`${extension.base}/panel.html`);
    try {
      await page.evaluate(
        ([load, early]) => {
          const asCall = (item: typeof early) => ({
            ...item,
            pageref: "page_1",
            time: 5,
            getContent: (done: (text?: string) => void) =>
              done(item.response?.content?.text),
          });
          window.__earlier = {
            pages: [{ id: "page_1" }],
            entries: [
              { ...asCall(load), _resourceType: "document" },
              asCall(early),
            ],
          };
        },
        [
          entry(
            "GET",
            "/flashjobs",
            { mimeType: "text/html", text: "<p></p>" },
            0
          ),
          entry("POST", "/api/saved-search", {}, 1),
        ] as const
      );
      await page.click("#toggle");
      await page.evaluate(
        (live) => {
          window.__deliver({
            ...live,
            getContent: (done) => done(live.response?.content?.text),
          });
        },
        entry("POST", "/api/search", {}, 30)
      );
      await page.click("#toggle");

      const steps = page.locator("#steps li");
      await steps.nth(1).waitFor();
      const texts = await steps.allInnerTexts();
      assert.equal(texts.length, 2);
      assert.match(itemAt(texts, 0), /POST \/api\/saved-search/u);
      assert.match(itemAt(texts, 1), /POST \/api\/search/u);
    } finally {
      await page.close();
    }
  }
);

test(
  "the panel strikes a Server Action and the page fetches through and writes the reason next to each",
  { skip },
  async () => {
    const page = await record(
      entriesIn(readFileSync(FIXTURE, "utf-8"), FIXTURE)
    );
    try {
      // After Stop the panel asks for the last clicks and then draws its list anew: an element that was found before is gone.
      await page.locator("#save:enabled").waitFor();
      const items = page.locator("#steps li");
      const leftOut = page.locator("#steps li.left-out");
      const action = leftOut.filter({ hasText: "POST /" });

      assert.equal(await items.count(), 18);
      assert.equal(await leftOut.count(), 3);
      assert.match(
        await shownText(action),
        /^POST \/ → 200 Left out of the script: Next\.js Server Action: its id changes with every build/u
      );
      assert.equal(await shownText(action.locator("s")), "POST / → 200");
      assert.match(
        await action
          .locator("s")
          .evaluate((node) => getComputedStyle(node).textDecorationLine),
        /line-through/u
      );
      assert.equal(
        await page.locator("#steps li:not(.left-out) s").count(),
        0,
        "no other step is struck through"
      );
      assert.equal(
        await shownText(page.locator("#status")),
        "Stopped. 18 requests kept, 3 of them left out of the script."
      );
      assert.equal(
        await page.locator("#unlinked li").count(),
        0,
        "nothing of the action is reported as hard-coded"
      );
      assert.match(
        await page.locator("#output").inputValue(),
        /\/\/ 13\. Left out: POST \/ \(Next\.js Server Action/u
      );
    } finally {
      await page.close();
    }
  }
);

test(
  "after Stop the list is drawn once, so a step that is found when Save is enabled stays in the page",
  { skip },
  async () => {
    const page = await record(
      entriesIn(readFileSync(FIXTURE, "utf-8"), FIXTURE),
      { isTimeStopped: true }
    );
    try {
      await page.locator("#save:enabled").waitFor();
      const struck = await page
        .locator("#steps li.left-out s")
        .first()
        .elementHandle();

      await page.clock.runFor(SECOND);

      assert.equal(
        await struck?.evaluate((node) => node.isConnected),
        true,
        "the list was drawn again after Save was enabled"
      );
    } finally {
      await page.close();
    }
  }
);

test(
  "a screen reader is given the reason as text in the step, and the step keeps its number and its remove button",
  { skip },
  async () => {
    const page = await record(
      entriesIn(readFileSync(FIXTURE, "utf-8"), FIXTURE)
    );
    try {
      // The accessibility tree has no trace of the strike-through, so the words have to carry it.
      const tree = await page.locator("#steps").ariaSnapshot();

      assert.match(
        tree,
        /- listitem:\n\s+- code: POST \/\n\s+- text: "→ 200 Left out of the script: Next\.js Server Action: [^"]+\."\n\s+- button "Remove step 13"/u
      );
      assert.doesNotMatch(tree, /deletion|strikethrough/iu);
      assert.equal(
        await page
          .locator("#steps li.left-out")
          .nth(2)
          .getByRole("button", { name: "Remove step 13" })
          .count(),
        1
      );

      await page.getByRole("button", { name: "Remove step 13" }).click();

      assert.equal(await page.locator("#steps li.left-out").count(), 2);
      assert.doesNotMatch(
        await page.locator("#output").inputValue(),
        /Server Action/u
      );
    } finally {
      await page.close();
    }
  }
);

test(
  "when a later step needs a value only a left-out step returned, the panel and the script both say the chain cannot be replayed",
  { skip },
  async () => {
    const page = await record(BLOCKED_CHAIN);
    try {
      const warning = await page.locator("#unlinked li").allInnerTexts();

      assert.equal(warning.length, 1);
      assert.match(
        itemAt(warning, 0),
        /^Cannot be replayed: step 3 URL path = thing-4f9a2c7e11\. Step 3 \(GET \/api\/things\/\{recorded value\}\) sends a value in its URL path that only the response of step 2 returned, and step 2 is left out \(Next\.js Server Action/u
      );
      assert.match(
        itemAt(warning, 0),
        /The script stops before it sends anything\. Remove step 3 in the panel/u
      );
      for (const language of ["typescript", "bash", "playwright"]) {
        await page.check(`input[name=language][value=${language}]`);
        assert.match(
          await page.locator("#output").inputValue(),
          /This chain cannot be replayed as recorded/u
        );
      }

      await page.getByRole("button", { name: "Remove step 3" }).click();

      assert.equal(await page.locator("#unlinked li").count(), 0);
      assert.doesNotMatch(
        await page.locator("#output").inputValue(),
        /cannot be replayed/u
      );
    } finally {
      await page.close();
    }
  }
);

test(
  "the command that runs the script is shown between the copy button and the script, for the language and the secrets chosen",
  { skip },
  async () => {
    const page = await record([
      entry("GET", "/api/me", {
        headers: [{ name: "Authorization", value: "Bearer demo-token" }],
      }),
    ]);
    try {
      const text = () => shownText(page.locator("#run"));
      const nodeRun =
        "Save as chain.mts and run with Node 22.18 or newer (on Node 23: 23.6 or newer): QADADDY_AUTHORIZATION='...' node chain.mts";

      assert.equal(await text(), nodeRun);
      const shown = await page.locator("#output").inputValue();
      assert.ok(
        shown.replace(":  ", ": ").includes(nodeRun),
        "the script has the same line"
      );
      const placeOf = async (id: string) =>
        there(await page.locator(id).boundingBox(), `the place of ${id}`);
      const [copy, run, output] = await Promise.all([
        placeOf("#copy"),
        placeOf("#run"),
        placeOf("#output"),
      ]);
      assert.ok(copy.y < run.y && run.y + run.height <= output.y);

      await page.uncheck("#redact");
      assert.match(await text(), /: node chain\.mts$/u);
      await page.check("input[name=language][value=bash]");
      assert.match(await text(), /: bash chain\.sh$/u);
      await page.click("#clear");
      assert.equal(await text(), "", "no script, no command");
    } finally {
      await page.close();
    }
  }
);

test(
  "choosing Playwright shows the test and the command that runs it, and TypeScript is the default",
  { skip },
  async () => {
    const page = await record(
      entriesIn(readFileSync(FIXTURE, "utf-8"), FIXTURE)
    );
    try {
      const output = () => page.locator("#output").inputValue();

      assert.deepEqual(
        await page
          .locator("input[name=language]")
          .evaluateAll((radios: HTMLInputElement[]) =>
            radios.map(({ value, checked }) => [value, checked])
          ),
        [
          ["typescript", true],
          ["bash", false],
          ["playwright", false],
          ["k6", false],
          ["browser", false],
          ["refusals", false],
        ]
      );
      assert.match(await output(), /export async function runChain\(\)/u);

      await page.getByLabel("Playwright").check();

      const text = await output();
      assert.match(
        text,
        /^import \{ test, expect, type APIResponse \} from '@playwright\/test';$/mu
      );
      assert.equal(text.match(/await test\.step\("/gu)?.length, 15);
      assert.match(
        text,
        /await test\.step\.skip\("13\. Left out: POST \/ \(Next\.js Server Action/u
      );
      assert.equal(
        await shownText(page.locator("#run")),
        "Save as chain.spec.ts in the test folder of your project and run with @playwright/test 1.50 or newer: QADADDY_PASSWORD='...' npx playwright test chain.spec.ts"
      );

      await page.uncheck("#redact");
      assert.match(
        await shownText(page.locator("#run")),
        /: npx playwright test chain\.spec\.ts$/u
      );
      assert.match(
        await output(),
        /const QADADDY_PASSWORD = process\.env\.QADADDY_PASSWORD \?\? "/u
      );
    } finally {
      await page.close();
    }
  }
);

// ---------- a page whose API is on another address ----------

test(
  "calls to another address than the page are counted as hidden, named, and kept with one click",
  { skip },
  async () => {
    const page = await record(ELSEWHERE);
    try {
      assert.equal(
        await page.locator("#origins").inputValue(),
        ORIGIN,
        "the page address is filled in"
      );
      assert.equal(
        await shownText(page.locator("#status")),
        'Stopped. 0 requests kept, 3 hidden by "Origins to keep".'
      );
      assert.deepEqual(await page.locator("#hidden li").allInnerTexts(), [
        `2 hidden requests to ${API} Keep`,
        `1 hidden request to ${STATS} Keep`,
      ]);
      assert.match(
        await page.locator("#output").inputValue(),
        /^\/\/ No requests to replay: none was recorded, or "Origins to keep" hides them all\.\n$/u
      );

      await page.getByRole("button", { name: `Keep ${API}` }).click();

      assert.equal(
        await page.locator("#origins").inputValue(),
        `${ORIGIN}, ${API}`
      );
      assert.equal(
        await shownText(page.locator("#status")),
        'Stopped. 2 requests kept, 1 hidden by "Origins to keep".'
      );
      assert.deepEqual(await page.locator("#hidden li").allInnerTexts(), [
        `1 hidden request to ${STATS} Keep`,
      ]);
      assert.equal(
        await page.locator("#links input").count(),
        1,
        "the id of the new post is linked"
      );
      assert.match(
        await page.locator("#output").inputValue(),
        /const BASE_URL = process\.env\.BASE_URL \?\? "https:\/\/member-api\.example\.com";/u
      );
    } finally {
      await page.close();
    }
  }
);

test("hidden calls are counted while recording too", { skip }, async () => {
  const page = await record([]);
  try {
    await page.click("#toggle");
    await page.evaluate(
      (item) => window.__deliver({ ...item, getContent: (done) => done("{}") }),
      itemAt(ELSEWHERE, 0)
    );
    await page.locator("#hidden li").waitFor();

    assert.equal(
      await shownText(page.locator("#status")),
      'Recording… 0 requests kept, 1 hidden by "Origins to keep".'
    );
    assert.equal(await page.locator("#hidden li").count(), 1);
  } finally {
    await page.close();
  }
});

test(
  '"Not recording" is said only before the first recording and after Clear',
  { skip },
  async () => {
    const page = await record([]);
    try {
      assert.equal(
        await shownText(page.locator("#status")),
        "Stopped. 0 requests kept. Only fetch and XHR calls are recorded."
      );

      await page.click("#clear");

      assert.equal(
        await shownText(page.locator("#status")),
        "Not recording. Press Start, then use the page."
      );
    } finally {
      await page.close();
    }
  }
);

test(
  "steps to several addresses show which one, and GraphQL steps show their operation",
  { skip },
  async () => {
    const graphql = at(API, entry("POST", "/graphql", {}, 4));
    const page = await record([
      entry("GET", "/config", {}, 1),
      {
        ...graphql,
        request: {
          ...graphql.request,
          postData: {
            mimeType: "application/json",
            text: '{"operationName":"CreatePost","variables":{}}',
          },
        },
      },
    ]);
    try {
      assert.match(
        await shownText(page.locator("#steps li").first()),
        /^GET \/config → 200/u,
        "one address needs no name"
      );

      await page.getByRole("button", { name: `Keep ${API}` }).click();

      const steps = await page.locator("#steps li").allInnerTexts();
      assert.match(
        itemAt(steps, 0),
        new RegExp(`^GET ${ORIGIN}/config → 200`, "u")
      );
      assert.match(
        itemAt(steps, 1),
        new RegExp(`^POST ${API}/graphql CreatePost → 200`, "u")
      );
    } finally {
      await page.close();
    }
  }
);

test(
  "a call a service worker passed on is one step, and × removes it",
  { skip },
  async () => {
    const post = entry(
      "POST",
      "/api/posts",
      { text: '{"id":"post-77aa01bc9"}' },
      1
    );
    const page = await record([
      {
        ...post,
        time: 9,
        response: {
          status: 200,
          content: { mimeType: "application/json", text: "" },
        },
      },
      {
        ...post,
        time: 20,
        response: { ...post.response, _fetchedViaServiceWorker: true },
      },
    ]);
    try {
      assert.equal(await page.locator("#steps li").count(), 1);

      await page.getByRole("button", { name: "Remove step 1" }).click();

      assert.equal(await page.locator("#steps li").count(), 0);
    } finally {
      await page.close();
    }
  }
);

test(
  "a step whose response body Chrome did not deliver says so",
  { skip },
  async () => {
    const page = await record([
      {
        ...entry("POST", "/api/login"),
        response: { status: 200, content: { mimeType: "application/json" } },
      },
    ]);
    try {
      assert.match(
        await shownText(page.locator("#steps li")),
        /^POST \/api\/login → 200 Chrome did not deliver its response body, so no later step can take a value from it\./u
      );
    } finally {
      await page.close();
    }
  }
);

test(
  "an answer that Chrome hands over in base64 is read: its id is linked to the call that sends it",
  { skip },
  async () => {
    const page = await record([]);
    try {
      await page.click("#toggle");
      await page.evaluate(
        ([made, read]) => {
          window.__deliver({
            ...made,
            getContent: (done) =>
              done(btoa('{"id":"post-77aa01bc9"}'), "base64"),
          });
          window.__deliver({ ...read, getContent: (done) => done("{}") });
        },
        [
          entry("POST", "/api/posts", {}, 1),
          entry("GET", "/api/posts/post-77aa01bc9", {}, 2),
        ] as const
      );
      await page.click("#toggle");

      assert.equal(await page.locator("#steps li").count(), 2);
      assert.equal(await page.locator("#links input").count(), 1);
    } finally {
      await page.close();
    }
  }
);

test(
  "a burst of calls is drawn once, not once per call, so a busy site does not freeze the panel",
  { skip },
  async () => {
    const page = await record([]);
    try {
      await page.click("#toggle");
      const drawn = await page.evaluateHandle(
        (items) => {
          const seen = { count: 0 };
          const steps = document.querySelector("#steps");
          if (steps === null) {
            throw new TypeError("The panel has no list");
          }
          new MutationObserver((changes) => {
            seen.count += changes.length;
          }).observe(steps, { childList: true });
          for (const item of items) {
            window.__deliver({ ...item, getContent: (done) => done("{}") });
          }
          return seen;
        },
        Array.from({ length: 50 }, (_, index) =>
          entry("GET", `/api/items/${index}`)
        )
      );
      await sleep(500);

      assert.equal(await page.locator("#steps li").count(), 50);
      assert.equal(await drawn.evaluate(({ count }) => count), 1);
    } finally {
      await page.close();
    }
  }
);

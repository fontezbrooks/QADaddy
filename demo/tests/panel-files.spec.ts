// The panel in a real page: saving and opening a file, the fields not to check, and the refusal test.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test, before, after } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { chromium } from "playwright-core";
import type { Browser, Page } from "playwright-core";

import { fromHar, refusalTest } from "../../extension/lib/recording.ts";
import type { Entry } from "../../extension/lib/types.ts";
import { entriesIn, get, itemAt, parse } from "../../extension/test/helpers.ts";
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

/** Opens the panel, records `entries` as the extension would receive them, and stops. */
const record = async (entries: Entry[]): Promise<Page> => {
  const page = await browser.newPage();
  await page.addInitScript(FAKE_CHROME);
  await page.goto(`${extension.base}/panel.html`);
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

// ---------- saving and opening ----------

const CSRF_ENTRIES = entriesIn(
  readFileSync(path.join(FIXTURES_DIR, "demo-csrf-chain.har.json"), "utf-8"),
  "the CSRF recording"
);
const QADADDY_PASSWORD = "demo-password";
const API_CALLS = 15;

/** Presses Save and returns the file name and the text of the download. */
const save = async (page: Page): Promise<{ name: string; text: string }> => {
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Save" }).click(),
  ]);
  return {
    name: download.suggestedFilename(),
    text: readFileSync(await download.path(), "utf-8"),
  };
};

const open = (
  page: Page,
  text: string,
  name = "saved.har.json"
): Promise<void> =>
  page.locator("#file").setInputFiles({
    name,
    mimeType: "application/json",
    buffer: Buffer.from(text),
  });

const stepTexts = (page: Page): Promise<string[]> =>
  page.locator("#steps li code").allInnerTexts();
const isUnticked = (page: Page): Promise<boolean[]> =>
  page
    .locator("#links input")
    .evaluateAll((boxes: HTMLInputElement[]) =>
      boxes.map((box) => !box.checked)
    );

/** Runs `check` with the panel after a recording, and closes the page. */
const withPanel = async (
  entries: Entry[],
  check: (page: Page) => Promise<void>
): Promise<void> => {
  const page = await record(entries);
  try {
    await check(page);
  } finally {
    await page.close();
  }
};

test(
  "Save downloads the steps in the list: not the removed one, not the calls to a hidden address",
  { skip },
  async () => {
    await withPanel(
      [...CSRF_ENTRIES, at(STATS, entry("POST", "/collect"))],
      async (page) => {
        assert.equal(await page.locator("#hidden li").count(), 1);
        await page.getByRole("button", { name: "Remove step 2" }).click();

        const { name, text } = await save(page);

        const entries = entriesIn(text, "the saved file");
        assert.equal(name, "localhost-3000.har.json");
        assert.equal(entries.length, API_CALLS - 1);
        assert.deepEqual(
          entries.map(
            ({ request }) =>
              `${request.method} ${request.url.replace(ORIGIN, "")}`
          ),
          await stepTexts(page)
        );
        assert.deepEqual(get(parse(text), "log", "_QADaddy", "origins"), [
          ORIGIN,
        ]);
        assert.doesNotMatch(text, /demo-password|stats\.example/u);
        assert.equal(
          await shownText(page.locator("#saved")),
          "Saved 14 requests as localhost-3000.har.json. 4 secrets were removed. Names, email addresses and other values are still in it."
        );
      }
    );
  }
);

test(
  "Save and Open are off while recording, and Save is off with nothing to save",
  { skip },
  async () => {
    await withPanel([], async (page) => {
      const [saveButton, openButton] = [
        page.getByRole("button", { name: "Save" }),
        page.getByRole("button", { name: "Open", exact: true }),
      ];
      assert.equal(await saveButton.isDisabled(), true, "an empty list");
      assert.equal(await openButton.isDisabled(), false);

      await page.click("#toggle");
      await page.evaluate(
        (item) =>
          window.__deliver({ ...item, getContent: (done) => done("{}") }),
        entry("GET", "/api/me")
      );
      await page.locator("#steps li").waitFor();
      assert.equal(await saveButton.isDisabled(), true, "recording");
      assert.equal(await openButton.isDisabled(), true, "recording");

      await page.click("#toggle");
      assert.equal(await saveButton.isDisabled(), false);
      assert.equal(await openButton.isDisabled(), false);
    });
  }
);

test(
  "with Redact secrets off, Save keeps the secrets and warns in red",
  { skip },
  async () => {
    await withPanel(CSRF_ENTRIES, async (page) => {
      await page.uncheck("#redact");

      const { text } = await save(page);

      assert.ok(text.includes(QADADDY_PASSWORD));
      assert.equal(
        await shownText(page.locator("#saved.error")),
        "Saved 15 requests as localhost-3000.har.json. This file holds your password, cookies and tokens. Do not share it."
      );
    });
  }
);

test("a save that fails says so", { skip }, async () => {
  await withPanel(CSRF_ENTRIES, async (page) => {
    await page.evaluate(() => {
      URL.createObjectURL = () => {
        throw new Error("no room");
      };
    });
    await page.getByRole("button", { name: "Save" }).click();

    assert.equal(
      await shownText(page.locator("#saved.error")),
      "Could not save the recording: no room"
    );
  });
});

test(
  "Save warns in red when a removed secret is in a text that a step sends",
  { skip },
  async () => {
    const call = entry("POST", "/graphql", {
      headers: [{ name: "Authorization", value: "Bearer abc123def456" }],
    });
    const query = {
      mimeType: "application/json",
      text: '{"query":"mutation { rename(by: \\"abc123def456\\") }"}',
    };
    await withPanel(
      [{ ...call, request: { ...call.request, postData: query } }],
      async (page) => {
        const { text } = await save(page);

        assert.doesNotMatch(text, /abc123def456/u);
        assert.match(
          await shownText(page.locator("#saved.error")),
          /A step sends a removed secret as it was recorded\. Scripts made from this file will send a stand-in there, or leave it out\.$/u
        );
      }
    );
  }
);

test(
  "Open brings back the steps, the origins, the unticked link and the same scripts",
  { skip },
  async () => {
    await withPanel(CSRF_ENTRIES, async (page) => {
      const output = async () => {
        const texts: string[] = [];
        for (const language of ["typescript", "bash", "playwright"]) {
          await page.check(`input[name=language][value=${language}]`);
          texts.push(await page.locator("#output").inputValue());
        }
        return texts;
      };
      await page.fill("#origins", `${ORIGIN}, ${API}`);
      await page.locator("#links input").nth(1).uncheck();
      await page.check("input[name=language][value=playwright]");
      await page
        .getByLabel("Fields not to check")
        .fill("data.assetIds, data[].timezone");
      const shownBefore = {
        steps: await stepTexts(page),
        unticked: await isUnticked(page),
        output: await output(),
      };
      const { text } = await save(page);
      await page.click("#clear");
      await page.fill("#origins", "");
      await page.fill("#skip-fields", "");
      assert.equal(await page.locator("#steps li").count(), 0);

      await open(page, text, "rooms.har.json");
      await page.locator("#steps li").first().waitFor();

      assert.deepEqual(
        {
          steps: await stepTexts(page),
          unticked: await isUnticked(page),
          output: await output(),
        },
        shownBefore
      );
      assert.equal(shownBefore.unticked.filter(Boolean).length, 1);
      assert.equal(
        await page.locator("#origins").inputValue(),
        `${ORIGIN}, ${API}`
      );
      assert.equal(
        await page.locator("#skip-fields").inputValue(),
        "data.assetIds, data[].timezone"
      );
      assert.ok(
        itemAt(shownBefore.output, 2).includes(
          '{"data":{"id":"string","name":"string","createdAt":"string"}}'
        ),
        "data.assetIds is left out"
      );
      assert.equal(
        await shownText(page.locator("#status")),
        "Stopped. 15 requests kept, 2 of them left out of the script."
      );
      assert.equal(
        await shownText(page.locator("#saved")),
        "Opened rooms.har.json."
      );
    });
  }
);

test(
  "after opening a file without secrets, Redact secrets is ticked and locked until the next recording",
  { skip },
  async () => {
    await withPanel(CSRF_ENTRIES, async (page) => {
      const { text } = await save(page);
      await page.uncheck("#redact");
      await open(page, text);
      await page.locator("#redact:disabled").waitFor();

      assert.equal(await page.locator("#redact").isChecked(), true);
      const described = await page
        .getByRole("checkbox", { name: "Redact secrets" })
        .getAttribute("aria-describedby");
      assert.equal(
        await shownText(page.locator(`#${described}`)),
        "The opened file has no secrets to show."
      );
      assert.match(
        await page.locator("#output").inputValue(),
        /missing\("QADADDY_PASSWORD"\)/u
      );

      const again = await save(page);
      assert.equal(again.text, text, "it is not cleaned twice");
      assert.equal(
        await shownText(page.locator("#saved")),
        "Saved 15 requests as localhost-3000.har.json. Its secrets were removed before. Names, email addresses and other values are still in it."
      );

      await page.click("#toggle");
      assert.equal(await page.locator("#redact").isDisabled(), false);
      await page.click("#toggle");
      await open(page, text);
      await page.locator("#redact:disabled").waitFor();
      await page.click("#clear");
      assert.equal(await page.locator("#redact").isDisabled(), false);
      assert.equal(await shownText(page.locator("#redact-note")), "");
    });
  }
);

test(
  "a file that cannot be opened says why, and the recording on screen stays",
  { skip },
  async () => {
    await withPanel(CSRF_ENTRIES, async (page) => {
      const steps = await stepTexts(page);
      for (const [text, message] of [
        ["hello", "Could not open bad.json: This is not a HAR file."],
        [
          '{"log":{"entries":[{}]}}',
          "Could not open bad.json: This is not a HAR file.",
        ],
        [
          '{"log":{"entries":[],"_QADaddy":{"version":2}}}',
          "Could not open bad.json: This file was made by a newer QADaddy.",
        ],
      ] as const) {
        await page.evaluate(() => {
          const saved = document.querySelector("#saved");
          if (saved === null) {
            throw new TypeError("The panel has no place for its message");
          }
          saved.textContent = "";
        });
        await open(page, text, "bad.json");
        await page.locator("#saved.error", { hasText: message }).waitFor();

        assert.deepEqual(await stepTexts(page), steps);
        assert.equal(await page.locator("#redact").isDisabled(), false);
      }
    });
  }
);

test(
  "the same file can be opened twice, and a HAR of another tool opens with every address kept",
  { skip },
  async () => {
    await withPanel([], async (page) => {
      const text = JSON.stringify({ log: { entries: ELSEWHERE } });
      for (let time = 1; time <= 2; time += 1) {
        await open(page, text, "network.har");
        await page.locator("#steps li").first().waitFor();

        assert.equal(await page.locator("#steps li").count(), ELSEWHERE.length);
        assert.equal(await page.locator("#origins").inputValue(), "");
        assert.equal(
          await page.locator("#redact").isDisabled(),
          false,
          "its secrets are still in it"
        );
        await page.click("#clear");
      }
    });
  }
);

test(
  "a call of the last recording that arrives after Open is not added to the opened one",
  { skip },
  async () => {
    await withPanel(CSRF_ENTRIES, async (page) => {
      const { text } = await save(page);
      await page.click("#toggle");
      await page.evaluate(
        (item) =>
          window.__deliver({
            ...item,
            getContent: (done) => {
              window.__late = () => done("{}");
            },
          }),
        entry("GET", "/api/late")
      );
      await page.click("#toggle");
      await open(page, text);
      await page.locator("#redact:disabled").waitFor();

      await page.evaluate(() => window.__late());
      await sleep(300);

      assert.equal(await page.locator("#steps li").count(), API_CALLS);
    });
  }
);

test(
  "the message of the last file goes when the panel is cleared or records again",
  { skip },
  async () => {
    await withPanel(CSRF_ENTRIES, async (page) => {
      await save(page);
      await page.click("#clear");

      assert.equal(await shownText(page.locator("#saved")), "");
    });
  }
);

// ---------- fields not to check ----------

test(
  "Fields not to check is shown for the Playwright test only, and changes the test while you type",
  { skip },
  async () => {
    await withPanel(CSRF_ENTRIES, async (page) => {
      const box = page.getByRole("textbox", { name: "Fields not to check" });
      const output = () => page.locator("#output").inputValue();
      for (const language of ["typescript", "bash"]) {
        await page.check(`input[name=language][value=${language}]`);
        assert.equal(await box.count(), 0, language);
      }
      const bash = await output();

      await page.check("input[name=language][value=playwright]");
      assert.equal(await box.inputValue(), "");
      assert.match(
        await output(),
        /"name":"string","assetIds":\[\],"createdAt":"string"/u
      );
      await box.pressSequentially("data.assetIds");

      assert.match(await output(), /"name":"string","createdAt":"string"/u);
      await box.fill("the response");
      assert.doesNotMatch(await output(), /fieldChanges/u);
      await page.check("input[name=language][value=bash]");
      assert.equal(
        await output(),
        bash,
        "the other scripts have no field checks"
      );
    });
  }
);

// ---------- the refusal test ----------

test(
  "Refusal test: the panel shows the test, the command, what it sends and what it cannot test",
  { skip },
  async () => {
    await withPanel(CSRF_ENTRIES, async (page) => {
      assert.equal(await page.locator("#refusals-row").isVisible(), false);
      await page.getByRole("radio", { name: "Refusal test" }).check();

      assert.equal(
        await page.locator("#output").inputValue(),
        refusalTest(fromHar(JSON.stringify({ log: { entries: CSRF_ENTRIES } })))
          .text
      );
      assert.equal(
        await shownText(page.locator("#run code")),
        "QADADDY_PASSWORD='...' QADADDY_EMAIL_2='...' QADADDY_PASSWORD_2='...' npx playwright test refusals.spec.ts"
      );
      const notes = await page
        .getByRole("list", { name: "What the refusal test sends" })
        .locator("li")
        .allInnerTexts();
      assert.deepEqual(notes, [
        "Sends 6 calls without sign-in, 3 calls without the CSRF token, 3 calls as another user, with the account in QADADDY_EMAIL_2 and QADADDY_PASSWORD_2. One that is not refused does its work: use a test system only, with accounts made for testing.",
        "Of 15 recorded calls 6 are tested. 6 more are exactly the same as a tested one. 1 is the sign-in. 2 cannot be replayed.",
      ]);
      assert.equal(await page.locator("#skip-fields-row").isVisible(), false);

      await page
        .getByRole("button", { name: "Remove step 1", exact: true })
        .click();
      assert.match(
        await shownText(page.locator("#refusal-notes")),
        /^The recording holds no sign-in with a user name and a password\. .*another address.*"Origins to keep".*\n/u
      );
      assert.match(
        await shownText(page.locator("#refusal-notes")),
        /Not tested as another user: the recording has no sign-in call/u
      );
      await page.getByRole("radio", { name: "Playwright test" }).check();
      assert.equal(await page.locator("#refusals-row").isVisible(), false);
    });
  }
);

test(
  "Refusal test: the statuses and the open calls change the test at once, and are saved and opened with the recording",
  { skip },
  async () => {
    await withPanel(CSRF_ENTRIES, async (page) => {
      const text = () => page.locator("#output").inputValue();
      const status = page.getByRole("textbox", {
        name: "Another user's record",
      });
      const openCalls = page.getByRole("textbox", {
        name: "Calls not to check",
      });
      await page.getByRole("radio", { name: "Refusal test" }).check();
      assert.equal(await status.getAttribute("placeholder"), "403, 404");
      assert.match(await text(), /"other user": \[403, 404\]/u);

      await status.fill("404, 200, 429");
      await openCalls.fill("no sign-in: GET /api/csrf");

      assert.match(await text(), /"other user": \[404\]/u);
      assert.match(
        await shownText(page.locator("#statuses-error")),
        /^Not the status of a refusal: 200, 429\./u
      );
      assert.match(
        await shownText(page.locator("#refusal-notes")),
        /Sends 5 calls without sign-in/u
      );
      const saved = await save(page);
      assert.deepEqual(get(parse(saved.text), "log", "_QADaddy", "refusals"), {
        statuses: { otherUser: [404] },
        openCalls: ["no sign-in: GET /api/csrf"],
      });
      await status.fill("");
      await openCalls.fill("");
      assert.match(await text(), /"other user": \[403, 404\]/u);
      const scriptBefore = await text();

      await open(page, saved.text);
      await page.getByText("Opened saved.har.json.").waitFor();

      assert.deepEqual(
        [await status.inputValue(), await openCalls.inputValue()],
        ["404", "no sign-in: GET /api/csrf"]
      );
      assert.notEqual(await text(), scriptBefore);
    });
  }
);

test(
  "Refusal test: a recording in which nobody is signed in says why there is no test",
  { skip },
  async () => {
    await withPanel([entry("GET", "/api/open")], async (page) => {
      await page.getByRole("radio", { name: "Refusal test" }).check();

      assert.match(
        await page.locator("#output").inputValue(),
        /^\/\/ No refusal test: no call was sent with a session, a token or a key after a sign-in\.\n$/u
      );
      assert.equal(await page.locator("#run code").count(), 0);
    });
  }
);

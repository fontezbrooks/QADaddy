// The clicks test of a sign-in form that the browser sends with a full page load, run by the real Playwright against a small site of
// such a form: it checks the page load before the form and the form's POST by method, address and status. A wrong or missing one fails
// with words that name the step, never a value. All values are made up.

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

import { browserTest } from "../../extension/lib/recording.ts";
import {
  at,
  open,
  recordingOf,
} from "../../extension/test/browser-recordings.ts";
import {
  PASSWORD,
  formRecording,
  formSite,
} from "../../extension/test/form-sign-in-shared.ts";
import { removeAfter } from "../../extension/test/helpers.ts";
import { play, projectIn } from "./browser-project.ts";
import { skip } from "./panel-page.ts";
import { listen } from "./proxy.ts";
import type { Listening } from "./proxy.ts";

const WRONG = "wrong-made-up-value";
const REFUSED =
  "The sign-in (step 2) was refused with 401. The recorded password may have changed: set QADADDY_PASSWORD, or record again.";
const SID = /(?:^|;\s*)sid=(?<sid>[^;]*)/u;

/** How the site differs from the recording: the form goes to another address, or its POST answers a plain page with 200. */
type Change = "none" | "moved" | "plain";

/** The form site of form-sign-in-shared.ts, with a label for the password field, changed as `change` says. Its page after the sign-in lists the rooms. */
const serveForms = (change: Change): Promise<Listening> => {
  const { answer } = formSite();
  return listen(({ method, url, headers, body }, response) => {
    const own = new URL(url, "http://site.test").pathname;
    if (change === "plain" && method === "POST") {
      response
        .writeHead(200, { "Content-Type": "text/html" })
        .end("<!doctype html><p>A page in place of the redirect</p>");
      return;
    }
    const {
      status,
      body: text,
      sid,
      location,
    } = answer({
      method,
      path: own === "/elsewhere" ? "/login" : own,
      sid: SID.exec(headers.cookie ?? "")?.groups?.sid,
      type: headers["content-type"] ?? "",
      body,
    });
    const page = text
      .replace(
        '<input name="password" type="password">',
        '<label>Password <input name="password" type="password"></label>'
      )
      .replace(
        'action="/login">',
        `action="/${change === "moved" ? "elsewhere" : "login"}">`
      )
      // The page after the sign-in lists the rooms, as the demo's does.
      .replace(
        "<p>Hello</p>",
        "<p>Hello</p><script>fetch('/api/rooms');</script>"
      );
    response.writeHead(status, {
      "Content-Type": text.startsWith("{")
        ? "application/json"
        : "text/html; charset=utf-8",
      ...(sid === undefined ? {} : { "Set-Cookie": `sid=${sid}; Path=/` }),
      ...(location === undefined ? {} : { Location: location }),
    });
    response.end(page);
  });
};

/**
 * The clicks test of the form recording on `base`: open the page, type the password, press "Sign in". With `isSoon`, the page lists
 * the rooms right after the sign-in, so the click waits for that call too, as on the demo.
 */
const clicksTest = (base: string, isSoon: boolean): string => {
  const [page, post, landing, rooms] = formRecording({ site: base });
  // at the time of the POST
  const listed =
    isSoon && rooms !== undefined
      ? { ...rooms, startedDateTime: at(1) }
      : rooms;
  return browserTest(
    recordingOf(
      [page, post, landing, listed].filter((entry) => entry !== undefined),
      [
        open(0, `${base}/login`),
        {
          kind: "fill",
          at: at(0.5),
          page: `${base}/login`,
          element: { tag: "input", name: "Password" },
          ref: "field:Password",
          field: "password",
          isPassword: true,
          locator: { by: "label", name: "Password" },
        },
        {
          kind: "click",
          at: at(0.9),
          page: `${base}/login`,
          element: { tag: "button", name: "Sign in" },
          ref: "click:Sign in",
          locator: { by: "role", role: "button", name: "Sign in" },
        },
      ]
    ),
    { redact: false }
  ).text;
};

let dir: string;
const sites: Listening[] = [];

before(() => {
  dir = mkdtempSync(path.join(tmpdir(), "qadaddy-form-clicks-"));
});
after(() =>
  removeAfter(dir, () => Promise.all(sites.map((site) => site.stop())))
);

const runOn = async ({
  change = "none",
  isSoon = false,
  env = {},
}: {
  change?: Change;
  isSoon?: boolean;
  env?: NodeJS.ProcessEnv;
}): Promise<{ code: unknown; printed: string; text: string }> => {
  const site = await serveForms(change);
  sites.push(site);
  const text = clicksTest(site.base, isSoon);
  const { code, printed } = await play(projectIn(dir, text), env);
  return { code, printed, text };
};

const ANSWERED = (status: number): RegExp =>
  new RegExp(
    String.raw`Step 2, the page load POST http://127\.0\.0\.1:\d+/login, was answered ${status}, not 303 as recorded\.`,
    "u"
  );

for (const isSoon of [false, true]) {
  const also = isSoon
    ? ", also when the click waits for an API call after it"
    : "";
  test(
    `the clicks test passes when the form's page loads answer as recorded, and it checked both of them${also}`,
    { skip },
    async () => {
      const { code, printed, text } = await runOn({ isSoon });

      assert.equal(code, 0, printed);
      assert.match(text, /page: 1, status: 200 \}/u);
      assert.match(text, /page: 2, status: 303 \}/u);
    }
  );

  test(
    `a refused sign-in fails at once at the form's page load, with the step and the variable to set, and no value${also}`,
    { skip },
    async () => {
      const { code, printed } = await runOn({
        isSoon,
        env: { QADADDY_PASSWORD: WRONG },
      });

      assert.equal(code, 1, printed);
      assert.ok(printed.includes(REFUSED), printed);
      assert.match(printed, ANSWERED(401));
      assert.doesNotMatch(printed, /no answer to/u);
      for (const value of [WRONG, PASSWORD, "Wrong email or password"]) {
        assert.equal(printed.includes(value), false, value);
      }
    }
  );
}

test(
  "a form whose POST answers another status than the recorded 303 fails at that step, and is no refused sign-in",
  { skip },
  async () => {
    const { code, printed } = await runOn({ change: "plain" });

    assert.equal(code, 1, printed);
    assert.match(printed, ANSWERED(200));
    assert.equal(printed.includes("The sign-in (step 2)"), false, printed);
    assert.equal(printed.includes("A page in place"), false, printed);
  }
);

test(
  "a form that no longer loads the recorded page fails at that step, and says which",
  { skip },
  async () => {
    const { code, printed } = await runOn({ change: "moved" });

    assert.equal(code, 1, printed);
    assert.match(
      printed,
      /Step 2, the page load: no answer to POST http:\/\/127\.0\.0\.1:\d+\/login/u
    );
    assert.equal(printed.includes(PASSWORD), false);
  }
);

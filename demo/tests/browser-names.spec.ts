// The browser test, run by the real Playwright, where several calls have one name.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, before, after } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { chromium } from "playwright-core";
import type { Browser, Page } from "playwright-core";

import {
  get,
  itemAt,
  listOf,
  parse,
  stringOf as textOf,
  fieldOf,
} from "../../extension/test/helpers.ts";
import {
  html,
  json,
  play,
  projectIn,
  testIn,
  uuid,
} from "./browser-project.ts";
import * as clicksPage from "./clicks-page.ts";
import { until } from "./clicks-page.ts";
import { executablePath, serveExtension, skip } from "./panel-page.ts";
import { listen } from "./proxy.ts";
import type { Call, Listening } from "./proxy.ts";
import { build } from "./site.ts";
import type { Site } from "./site.ts";

let dir: string;
let extension: Site;
let browser: Browser;

before(async () => {
  if (skip) {
    return;
  }
  dir = mkdtempSync(path.join(tmpdir(), "qadaddy-rows-"));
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

const withPage = (
  address: string,
  use: (beside: clicksPage.Beside) => Promise<void>
): Promise<void> => clicksPage.withPage({ browser, extension }, address, use);
const makeProject = (text: string): string => projectIn(dir, text);

// ---------- rows ----------

/** Records `use(page)` on a small site, writes the test and gives its text and the calls the recording made. `api` is the address of its API, if that is another one. */
const recordOnSite = async (
  site: Listening,
  use: (page: Page) => Promise<unknown>,
  api = ""
): Promise<{ text: string; made: string[] }> => {
  let text = "";
  await withPage(`${site.base}/`, async ({ page, panel, begin, toggle }) => {
    if (api) {
      await panel.fill("#origins", `${site.base}, ${api}`);
    }
    await begin();
    // what the page loaded before the recording is in no recorded answer
    await page.reload();
    await page.getByRole("button").first().waitFor();
    await page.waitForLoadState("networkidle");
    await use(page);
    // the last calls reach the panel
    await sleep(500);
    await toggle();
    await until(() => panel.locator("#save").isEnabled(), "the last click");
    await panel.check("input[name=language][value=browser]");
    text = await panel.locator("#output").inputValue();
  });
  return {
    text,
    made: site.received
      .splice(0)
      .filter(({ method }) => method !== "GET")
      .map(({ method, url }) => `${method} ${url}`),
  };
};

// ---------- calls with one name ----------

type Kind = "list" | "count";
const KIND_NAMES: Kind[] = ["list", "count"];
const CARDS = {
  list: { data: { cards: [{ id: "a", title: "One" }] } },
  count: { data: { cards: 7 } },
};
const gql = (kind: string, more = "") =>
  `post('/graphql', { operationName: 'Cards', query: 'query Cards { cards }', variables: { at: new Date().toISOString(), filter: { kind: '${kind}' }${more} } })`;
const HASH = { list: `${"a".repeat(63)}1`, count: `${"b".repeat(63)}2` };
const PAIRS: Record<string, string[]> = {
  "GraphQL variables": [gql("list"), gql("count")],
  "a query in the address": [
    "get('/api/cards?kind=list&_=' + Date.now())",
    "get('/api/cards?kind=count&_=' + Date.now())",
  ],
  "several operations in one request": KIND_NAMES.map(
    (kind) =>
      `post('/graphql', [{ operationName: 'Me', query: 'query Me { me }' }, { operationName: 'Cards', query: 'query Cards { cards }', variables: { kind: '${kind}' } }])`
  ),
  "only a hash and variables": KIND_NAMES.map(
    (kind) =>
      `post('/graphql', { operationName: 'Cards', variables: { session: crypto.randomUUID() }, extensions: { persistedQuery: { version: 1, sha256Hash: '${HASH[kind]}' } } })`
  ),
};
/** Which of the two a request asks for. */
const kindOf = ({ url, body }: Call): Kind =>
  `${url}${body}`.includes("count") || body.includes(HASH.count)
    ? "count"
    : "list";

interface PairSite extends Listening {
  answers: Partial<Record<Kind, { status?: number; body?: unknown }>>;
  send: string[];
  pages: number;
}

/**
 * A page whose button sends `pair` at once. Every page has another order of sending, and of answering. `answers` can change
 * what the site says, and `send` what the page sends.
 */
const pairSite = async (pair: string[]): Promise<PairSite> => {
  const site: Omit<PairSite, keyof Listening> = {
    answers: {},
    send: pair,
    pages: 0,
  };
  const server = await listen((call, response) => {
    if (call.url === "/") {
      site.pages += 1;
      const calls = site.pages % 2 === 0 ? site.send : site.send.toReversed();
      html(
        response,
        `<button onclick="go()">Show</button><p></p><script>
        const get = (url) => fetch(url).then((r) => r.json());
        const post = (url, body) => fetch(url, { method: 'POST', body: JSON.stringify(body) }).then((r) => r.json());
        const go = async () => { await Promise.all([${calls.join(", ")}]); document.querySelector('p').textContent = 'Done'; };</script>`
      );
      return;
    }
    const kind = kindOf(call);
    const { status = 200, body = CARDS[kind] } = site.answers[kind] ?? {};
    const isLate = site.pages % 4 < 2 === (kind === "list");
    setTimeout(() => json(response, body, status), isLate ? 40 : 0);
  });
  return Object.assign(site, {
    base: server.base,
    received: server.received,
    stop: server.stop,
  });
};

const recordPair = (site: Listening, api?: string) =>
  recordOnSite(
    site,
    async (page) => {
      await page.getByRole("button").click();
      await page.getByText("Done").waitFor();
    },
    api
  );

for (const [name, pair] of Object.entries(PAIRS)) {
  test(
    `two calls with one name, told apart by ${name}: both are checked, and a healthy site passes 50 times`,
    { skip },
    async () => {
      const site = await pairSite(pair);
      try {
        const { text } = await recordPair(site);
        const folder = makeProject(text);
        const { code, printed } = await play(folder, {}, [
          "--repeat-each=50",
          "--workers=5",
        ]);

        assert.equal(code, 0, printed.slice(0, 3000));
        assert.match(printed, /50 passed/u);
        assert.match(text, /checks the 2 calls behind/u);

        for (const kind of KIND_NAMES) {
          site.answers = { [kind]: { status: 500, body: {} } };
          const failed = await play(folder, {}, ["--repeat-each=4"]);
          assert.match(
            failed.printed,
            /4 failed/u,
            `${kind} fails: ${failed.printed.slice(0, 2000)}`
          );
          assert.match(
            failed.printed,
            /› Click "Show" › \d\. .*\n[^]*The server answered 500/u
          );
        }
        site.answers = { list: { body: { data: { cards: [{ id: "a" }] } } } };
        const lost = await play(folder, {}, ["--repeat-each=4"]);
        assert.match(lost.printed, /4 failed/u, lost.printed.slice(0, 2000));
        assert.match(lost.printed, /cards\[\]\.title/u);

        site.answers = {};
        for (const left of name === "GraphQL variables" ? [0, 1] : []) {
          // waits 10 seconds each time
          site.send = [itemAt(pair, left)];
          const gone = await play(folder, {}, [
            "--repeat-each=2",
            "--workers=2",
          ]);
          assert.match(gone.printed, /2 failed/u, gone.printed.slice(0, 2000));
          assert.match(
            gone.printed,
            /› Click "Show"[^]*no answer to (?:POST|GET) /u
          );
        }
      } finally {
        await site.stop();
      }
    }
  );
}

test(
  "a call whose variables are others than in the recording is still taken, and the report says that its fields are not checked",
  { skip },
  async () => {
    const site = await pairSite([gql("list"), gql("count")]);
    try {
      const { text } = await recordPair(site);
      const folder = makeProject(text);
      // neither of the two
      site.send = [gql("lists"), gql("count")];
      site.answers = { list: { body: { data: { cards: null } } } };
      const { code, printed } = await play(folder, {}, [
        "--reporter=json",
        "--repeat-each=4",
      ]);

      assert.equal(code, 0, printed.slice(0, 3000));
      const annotations = listOf(
        get(testIn(printed), "annotations"),
        "the notes"
      );
      assert.equal(annotations.length, 1);
      assert.match(
        textOf(get(annotations[0], "description"), "the note"),
        /^Not checked: the fields of an answer to POST .*\/graphql Cards\. Several calls have this name/u
      );
    } finally {
      await site.stop();
    }
  }
);

test(
  "the only call of its name is taken, also when it asks for what another one asked for before, and so are two that ask for the same",
  { skip },
  async () => {
    // the site remembers how the list was sorted
    let isByDate = false;
    const toggling = await listen((call, response) => {
      if (call.url.startsWith("/api/")) {
        json(response, { names: [] });
      } else {
        html(
          response,
          `<button onclick="sort()">Sort</button><script>let isByDate = ${isByDate}; const load = () => fetch('/api/list?by=' + (isByDate ? 'date' : 'name')); load(); const sort = () => { isByDate = !isByDate; load(); };</script>`
        );
        isByDate = !isByDate;
      }
    });
    const site = await pairSite([gql("list"), gql("count")]);
    try {
      const { text } = await recordOnSite(toggling, (page) =>
        page.getByRole("button").click()
      );
      assert.match(text, /like: \{"\?by"/u);
      const sorted = await play(makeProject(text), {}, ["--repeat-each=2"]);
      assert.equal(sorted.code, 0, sorted.printed.slice(0, 2000));

      const pair = makeProject(await fieldOf(recordPair(site), "text"));
      for (const kind of ["list", "count"]) {
        site.send = [gql(kind), gql(kind)];
        const same = await play(pair, {}, ["--repeat-each=2"]);
        assert.equal(same.code, 0, `${kind}: ${same.printed.slice(0, 2000)}`);
      }
    } finally {
      await Promise.all([toggling.stop(), site.stop()]);
    }
  }
);

test(
  "two calls that only ids of this run tell apart: a healthy site passes, whichever answer comes first",
  { skip },
  async () => {
    let made = 0;
    const site = await listen((call, response) => {
      if (call.url === "/") {
        html(
          response,
          `<button onclick="go()">Make</button><p></p><script>
      const post = async (url, body) => (await fetch(url, { method: 'POST', body: JSON.stringify(body) })).json();
      const go = async () => { const { ids } = await post('/api/make', { name: 'x' }); if (Math.random() < 0.5) ids.reverse();
        await Promise.all(ids.map((id) => post('/graphql', { operationName: 'Card', query: 'query Card { card }', variables: { id } }))); document.querySelector('p').textContent = 'Done'; };</script>`
        );
      } else if (call.url === "/api/make") {
        json(response, { ids: [uuid((made += 2)), uuid(made + 1)] }, 201);
      } else if (call.url === "/graphql") {
        const isFirst =
          Number(
            textOf(get(parse(call.body), "variables", "id"), "the id").slice(
              0,
              8
            )
          ) %
            2 ===
          0;
        setTimeout(
          () =>
            json(response, {
              data: { title: "x", parts: isFirst ? [1] : null },
            }),
          Math.random() * 40
        );
      } else {
        json(response, {});
      }
    });
    try {
      const { text } = await recordPair(site);
      const { code, printed } = await play(makeProject(text), {}, [
        "--repeat-each=20",
        "--workers=5",
      ]);

      assert.equal(code, 0, printed.slice(0, 3000));
      assert.match(
        text,
        /\/\/ Not checked: fields that only some of the answers have/u
      );
    } finally {
      await site.stop();
    }
  }
);

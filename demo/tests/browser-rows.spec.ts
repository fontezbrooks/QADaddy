// The written browser test on pages with rows and with calls of one name: each is recorded in a real Chromium, and the fourth
// output of the panel is run with the real test runner. The chain of the demo site and small sites are in browser.spec.ts.
// Run alone:   node --test tests/browser-rows.spec.ts

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, before, after } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { chromium } from "playwright-core";
import type { Browser, Page } from "playwright-core";

import { browserTest, fromHar } from "../../extension/lib/recording.ts";
import {
  get,
  listOf,
  parse,
  fieldOf,
  removeAfter,
} from "../../extension/test/helpers.ts";
import {
  SPEEDS,
  html,
  json,
  play,
  projectIn,
  testIn,
  uuid,
} from "./browser-project.ts";
import * as clicksPage from "./clicks-page.ts";
import { PASSWORD, create, signIn, until } from "./clicks-page.ts";
import { executablePath, serveExtension, skip } from "./panel-page.ts";
import { listen } from "./proxy.ts";
import type { Listening } from "./proxy.ts";
import { build, start } from "./site.ts";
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

after(() =>
  removeAfter(dir, async () => {
    await browser?.close();
    await extension?.stop();
  })
);

const withPage = (
  address: string,
  use: (beside: clicksPage.Beside) => Promise<void>
): Promise<void> => clicksPage.withPage({ browser, extension }, address, use);
const makeProject = (text: string): string => projectIn(dir, text);

// ---------- rows ----------

test(
  "the chain with Add on the demo passes 20 times on one database, with ever more rooms of one name",
  { skip },
  async () => {
    const site = await start(path.join(dir, "rows.db"), {
      AUTH_RATE_LIMIT: "off",
    });
    try {
      let text = "";
      await withPage(
        `${site.base}/sign-in`,
        async ({ page, panel, begin, toggle, seen, save }) => {
          await begin();
          await signIn(page);
          await create(page, "Lobby clock", "Create asset");
          await create(page, "Boardroom", "Create room");
          const card = page.locator("li.card", { hasText: "Boardroom" });
          await card.getByRole("button", { name: "Add", exact: true }).click();
          await page.getByText("Added to Boardroom").waitFor();
          await card.getByText("Share this room").click();
          await card.getByRole("button", { name: "Create invite" }).click();
          await card.getByRole("button", { name: "Revoke" }).click();
          await page.getByText("Revoked an invite to Boardroom").waitFor();
          await seen('Click "Revoke"');
          await toggle();
          await until(
            () => panel.locator("#save").isEnabled(),
            "the last click"
          );
          await panel.check("input[name=language][value=browser]");
          text = await panel.locator("#output").inputValue();
          const actions = listOf(
            get(parse(await save()), "log", "_QADaddy", "actions"),
            "the saved actions"
          );
          assert.deepEqual(
            actions
              .filter((action) => get(action, "row"))
              .map((action) => [
                get(action, "element", "name"),
                listOf(get(action, "row", "rows"), "the rows").length,
              ]),
            [
              ["Add", 1],
              ["Share this room", 1],
              ["Create invite", 1],
              ["Revoke", 1],
            ]
          );
          // as the panel makes it: with the recorded password of a file that holds it
          const saved = fromHar(await save());
          assert.equal(
            browserTest(saved, { redact: saved.isCleaned }).text,
            text
          );
        }
      );
      const { code, printed } = await play(
        makeProject(text),
        { QADADDY_PASSWORD: PASSWORD },
        ["--repeat-each=20", "--workers=2"]
      );

      assert.equal(code, 0, printed);
      assert.match(printed, /20 passed/u);
    } finally {
      await site.stop();
    }
  }
);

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
const writesOf = (site: Listening): string[] =>
  site.received
    .splice(0)
    .filter(({ method }) => method !== "GET")
    .map(({ method, url }) => `${method} ${url}`);
/** A site with a list of records, whose newest comes first. POST gives no id. `row(record)` is the HTML of one, `press` does its write. */
const listSite = async (
  row: string,
  {
    count = 4,
    around = '<ul id="list"></ul>',
    draw = 'list.innerHTML = records.map(row).join("");',
  }: { count?: number; around?: string; draw?: string } = {}
): Promise<Listening & { records: { id: string; name: string }[] }> => {
  const records = Array.from({ length: count }, (_, n) => ({
    id: uuid(n + 1),
    name: "Same",
  }));
  const site = await listen((call, response) => {
    if (call.url === "/api/records" && call.method === "POST") {
      records.unshift({ id: uuid(records.length + 1), name: "Same" });
      json(response, {}, 204);
    } else if (call.url === "/api/records") {
      json(response, { data: [...records] });
    } else if (call.url.startsWith("/api/")) {
      json(response, {});
    } else {
      html(
        response,
        `<button onclick="make()">New</button>${around}<script>let records = []; const list = document.querySelector('#list'); const row = ${row};
      const press = (id) => fetch('/api/records/' + id, { method: 'PUT' });
      const load = async () => { records = (await (await fetch('/api/records')).json()).data; ${draw} };
      const make = async () => { await fetch('/api/records', { method: 'POST' }); await load(); }; load();</script>`
      );
    }
  });
  return { ...site, records };
};
const onlyOne = (id: string): string => `[data-record="${id}"]`;

// Where the id of a row can be, and what is clicked: [the row, the target in the row of `id`].
const LISTS: Record<string, [row: string, target: (id: string) => string]> = {
  "in its text": [
    `(r) => \`<li data-x="1"><b>\${r.name}</b><i>\${r.id}</i><button onclick="press('\${r.id}')">Open</button></li>\``,
    (id) => `li:has-text("${id}") button`,
  ],
  "in a link": [
    `(r) => \`<li><a href="#/records/\${r.id}/edit">\${r.name}</a><button onclick="press('\${r.id}')">Open</button></li>\``,
    (id) => `li:has([href*="${id}"]) button`,
  ],
  "in an attribute of the row": [
    `(r) => \`<li data-record="\${r.id}">\${r.name}<button onclick="press('\${r.id}')">Open</button></li>\``,
    (id) => `${onlyOne(id)} button`,
  ],
  "in a test id of the button itself": [
    `(r) => \`<div>\${r.name}<button data-testid="open-\${r.id}" onclick="press('\${r.id}')">Open</button></div>\``,
    (id) => `[data-testid="open-${id}"]`,
  ],
  "in a row that is clicked itself": [
    `(r) => \`<li data-record="\${r.id}" onclick="press('\${r.id}')"><span>\${r.name}</span> <small>\${Math.random()}</small></li>\``,
    (id) => `${onlyOne(id)} small`,
  ],
};

for (const [name, [row, target]] of Object.entries(LISTS)) {
  test(
    `with the id ${name}, an old record is found again and a new one is the new one, also with more records in front`,
    { skip },
    async () => {
      const site = await listSite(row);
      try {
        const { text, made } = await recordOnSite(site, async (page) => {
          await page.locator(target(uuid(2))).click();
          await page.getByRole("button", { name: "New" }).click();
          await page.locator(target(uuid(5))).click();
        });
        assert.deepEqual(made, [
          `PUT /api/records/${uuid(2)}`,
          "POST /api/records",
          `PUT /api/records/${uuid(5)}`,
        ]);

        for (let run = 1; run <= 2; run += 1) {
          const { code, printed } = await play(makeProject(text), {});
          assert.equal(code, 0, printed);
          assert.deepEqual(writesOf(site), [
            `PUT /api/records/${uuid(2)}`,
            "POST /api/records",
            `PUT /api/records/${uuid(5 + run)}`,
          ]);
        }
      } finally {
        await site.stop();
      }
    }
  );
}

test(
  "a list that draws only the rows in sight is scrolled until the row is there",
  { skip },
  async () => {
    const site = await listSite(
      `(r) => \`<div role="row" data-record="\${r.id}" style="height:30px">\${r.name}<button onclick="press('\${r.id}')">Open</button></div>\``,
      {
        count: 300,
        around:
          '<div id="scroll" style="height:200px;overflow:auto"><div id="list" style="position:relative"></div></div><div style="height:60px;overflow:auto"><div role="row" style="height:200px">Another list</div></div>',
        draw: `const box = document.querySelector('#scroll'); const show = () => { const from = Math.floor(box.scrollTop / 30); list.style.height = records.length * 30 + 'px'; list.innerHTML = '<div style="position:absolute;top:' + from * 30 + 'px">' + records.slice(from, from + 8).map(row).join('') + '</div>'; }; box.onscroll = show; show();`,
      }
    );
    try {
      const { text } = await recordOnSite(site, async (page) => {
        await page.locator("#scroll").evaluate((box) => {
          box.scrollTop = 4000;
        });
        await page.locator(`${onlyOne(uuid(136))} button`).click();
      });
      const { code, printed } = await play(makeProject(text), {});

      assert.equal(code, 0, printed);
      assert.deepEqual(writesOf(site), [`PUT /api/records/${uuid(136)}`]);
    } finally {
      await site.stop();
    }
  }
);

for (const broken of ["", "status", "field"]) {
  test(
    `on a page that opens with a small write and reads, the reads are checked${broken && `: the test fails when one has another ${broken}`}`,
    { skip },
    async () => {
      let isBroken = false;
      const site = await listen((call, response) => {
        if (call.url === "/api/me") {
          json(
            response,
            isBroken && broken === "field" ? {} : { name: "Ann" },
            isBroken && broken === "status" ? 500 : 200
          );
        } else if (call.url.startsWith("/api/")) {
          json(response, { ok: true });
        } else {
          html(
            response,
            "<button onclick=\"fetch('/api/visited', { method: 'POST' }); fetch('/api/me'); fetch('/api/plan')\">Open</button>"
          );
        }
      });
      try {
        const { text } = await recordOnSite(site, (page) =>
          page.getByRole("button").click()
        );
        isBroken = true;
        const { code, printed } = await play(makeProject(text), {});

        assert.equal(code, broken === "" ? 0 : 1, printed);
        if (broken) {
          assert.match(printed, /› Click "Open" › \d+\. GET \/api\/me/u);
        }
      } finally {
        await site.stop();
      }
    }
  );
}

test(
  "a page that notes each visit and reads one GraphQL list for two teams: no record counts as a new one, and the same row is opened",
  { skip },
  async () => {
    const teams: Record<string, number[]> = { a: [1], b: [3, 2] };
    const site = await listen((call, response) => {
      if (call.url === "/graphql") {
        json(response, {
          data: {
            list: (
              teams[String(get(parse(call.body), "variables", "team"))] ?? []
            ).map((n) => ({ id: uuid(n), type: "room" })),
          },
        });
      } else if (call.url.startsWith("/api/")) {
        json(response, {});
      } else {
        html(
          response,
          `<button onclick="show('b')">Other team</button><ul id="list"></ul><script>
      const send = async (query, variables) => (await fetch('/graphql', { method: 'POST', body: JSON.stringify({ operationName: 'List', query, variables }) })).json();
      const show = async (team) => { send('mutation List { visited }', { type: 'room' }); const { data } = await send('query List { list { id } }', { team });
        list.innerHTML = data.list.map(({ id }) => '<li>' + id + '<button onclick="fetch(\\'/api/records/' + id + '\\', { method: \\'PUT\\' })">Open</button></li>').join(''); };
      show('a');</script>`
        );
      }
    });
    try {
      const { text, made } = await recordOnSite(site, async (page) => {
        await page.getByRole("button", { name: "Other team" }).click();
        await page
          .locator("li", { hasText: uuid(2) })
          .getByRole("button")
          .click();
      });
      assert.ok(made.includes(`PUT /api/records/${uuid(2)}`));
      // somebody made one meanwhile
      teams.b = [4, 3, 2];
      site.received.length = 0;
      const { code, printed } = await play(makeProject(text), {});

      assert.equal(code, 0, printed);
      assert.equal(writesOf(site).at(-1), `PUT /api/records/${uuid(2)}`);
      assert.match(text, /nothing says that the write made it/u);
    } finally {
      await site.stop();
    }
  }
);

test(
  "a row of a list that has a hidden copy is found by its id, and one without an id by its number",
  { skip },
  async () => {
    // A button is found by its role, and Playwright looks for those only outside of hidden parts. A text is found everywhere.
    const site = await listSite(
      `(r) => \`<li data-record="\${r.id}">\${r.name}<i onclick="press('\${r.id}')">Open</i></li><li><i onclick="press('none')">Plain</i></li>\``,
      {
        count: 3,
        around:
          '<div aria-hidden="true"><ul id="copy"></ul></div><ul id="list"></ul>',
        draw: "copy.innerHTML = list.innerHTML = records.map(row).join('');",
      }
    );
    try {
      const { text } = await recordOnSite(site, async (page) => {
        await page.locator(`#list ${onlyOne(uuid(2))} i`).click();
        await page.locator("#list i", { hasText: "Plain" }).nth(1).click();
      });
      site.received.length = 0;
      const { code, printed } = await play(makeProject(text), {});

      assert.equal(code, 0, printed);
      assert.deepEqual(writesOf(site), [
        `PUT /api/records/${uuid(2)}`,
        "PUT /api/records/none",
      ]);
      assert.match(text, /const row = /u);
      assert.match(text, /, 3\);/u, "the copy is not counted");
    } finally {
      await site.stop();
    }
  }
);

test(
  "the reads that a slow page sends after its first answer are checked, at both speeds, and the test fails when one of them does",
  { skip },
  async () => {
    let isBroken = false;
    const site = await listen((call, response) => {
      if (call.url === "/api/me") {
        setTimeout(() => json(response, { id: 1 }), 1400);
      } else if (call.url.startsWith("/api/")) {
        json(
          response,
          { ok: true },
          isBroken && call.url === "/api/team" ? 500 : 200
        );
      } else {
        html(
          response,
          `<button onclick="go()">Open</button><p></p><script>const get = (path) => fetch('/api/' + path).then((r) => r.json());
      const go = async () => { await get('me'); await Promise.all([get('team'), get('plan')]); document.querySelector('p').textContent = 'Done'; };</script>`
        );
      }
    });
    try {
      const { text } = await recordPair(site);
      assert.match(text, /checks the 3 calls behind/u);
      const folder = makeProject(text);
      for (const [speed, env] of Object.entries(SPEEDS)) {
        const { code, printed } = await play(folder, env, ["--repeat-each=3"]);
        assert.equal(code, 0, `${speed} ${printed}`);
      }
      isBroken = true;
      assert.match(
        await fieldOf(play(folder, {}), "printed"),
        /› Click "Open" › \d\. GET \/api\/team/u
      );
    } finally {
      await site.stop();
    }
  }
);

test(
  "reads that follow an answer from another address are checked, also when the browser first had to ask that address for leave",
  { skip },
  async () => {
    const CORS = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "*",
    };
    const api = await listen((call, response) => {
      const answer = () =>
        response
          .writeHead(200, { ...CORS, "Content-Type": "application/json" })
          .end('{"ok":true}');
      const ownDelay = call.url === "/api/me" ? 1400 : 0;
      setTimeout(answer, call.method === "OPTIONS" ? 300 : ownDelay);
    });
    const site = await listen((call, response) =>
      html(
        response,
        `<button onclick="go()">Open</button><p></p><script>const get = (path, headers) => fetch('${api.base}/api/' + path, { headers }).then((r) => r.json());
    const go = async () => { await get('me', { 'X-Team': '1' }); await Promise.all(['team', 'plan', 'menu'].map((path) => get(path))); document.querySelector('p').textContent = 'Done'; };</script>`
      )
    );
    try {
      const { text } = await recordPair(site, api.base);
      assert.match(text, /checks the 4 calls behind/u);
      const { code, printed } = await play(makeProject(text), {});
      assert.equal(code, 0, printed);
    } finally {
      await Promise.all([site.stop(), api.stop()]);
    }
  }
);

test(
  "a list that loads each part as it comes into sight is not scrolled past faster than it loads, and its hidden copy is left alone",
  { skip },
  async () => {
    const site = await listen((call, response) => {
      const from = Number(
        new URL(call.url, "http://x").searchParams.get("from")
      );
      if (call.url.startsWith("/api/records?")) {
        setTimeout(
          () =>
            json(response, {
              data: Array.from({ length: 20 }, (_, i) => ({
                id: uuid(from + i),
              })),
            }),
          from === 0 ? 2500 : 600
        );
      } else if (call.url.startsWith("/api/")) {
        json(response, { ok: true });
      } else {
        html(
          response,
          `<div inert><div class="box" style="height:400px;overflow:auto"><ul style="height:8000px;position:relative;margin:0"></ul></div></div><div class="box" id="box" style="height:400px;overflow:auto"><ul style="height:8000px;position:relative;margin:0"></ul></div><script>
      for (const box of document.querySelectorAll('.box')) { const list = box.firstChild; list.innerHTML = '<li>Wait</li>'; let shown; const draw = async () => { const from = Math.floor(box.scrollTop / 800) * 20; if (from === shown) return; shown = from;
        const { data } = await (await fetch('/api/records?from=' + from)).json(); if (from !== shown) return;
        list.innerHTML = data.map(({ id }, at) => '<li style="position:absolute;top:' + (from + at) * 40 + 'px">' + id + '<button onclick="fetch(\\'/api/records/' + id + '\\', { method: \\'PUT\\' })">Open</button></li>').join(''); };
      draw(); box.onscroll = draw; }</script>`
        );
      }
    });
    try {
      const { text } = await recordOnSite(site, async (page) => {
        await page.locator("#box li", { hasText: uuid(0) }).waitFor();
        await page.locator("#box").evaluate((box) => {
          box.scrollTop = 1600;
        });
        await page
          .locator("#box li", { hasText: uuid(45) })
          .getByRole("button")
          .click();
      });
      const { code, printed } = await play(makeProject(text), {});
      assert.equal(code, 0, printed);
    } finally {
      await site.stop();
    }
  }
);

test(
  "a record that was there before: on another database its id is set from the environment, and without that its row is missed by name",
  { skip },
  async () => {
    const site = await listSite(
      `(r) => \`<li data-record="\${r.id}">\${r.name}<button onclick="press('\${r.id}')">Open</button></li>\``
    );
    try {
      const { text } = await recordOnSite(site, (page) =>
        page.locator(`${onlyOne(uuid(2))} button`).click()
      );
      const folder = makeProject(text);
      // as GitHub Actions gives a variable that is not set
      const same = await play(folder, { QADADDY_RECORD_ID: "" });
      assert.equal(same.code, 0, same.printed);
      assert.deepEqual(writesOf(site), [`PUT /api/records/${uuid(2)}`]);

      site.records.splice(
        0,
        4,
        ...[11, 12, 13].map((n) => ({ id: uuid(n), name: "Same" }))
      );
      const set = await play(folder, { QADADDY_RECORD_ID: uuid(12) });
      assert.equal(set.code, 0, set.printed);
      assert.deepEqual(writesOf(site), [`PUT /api/records/${uuid(12)}`]);

      const other = await play(folder, {});
      assert.equal(other.code, 1);
      assert.match(other.printed, /› Click "Open"/u);
      assert.match(
        other.printed,
        /no row with the id of this record in QADADDY_RECORD_ID\. Is this another database\? Then set QADADDY_RECORD_ID to the id of a record there/u
      );

      for (const id of [
        'x"], li, [y="',
        `${uuid(12)}"`,
        "a b c d e",
        "12345",
        "one/../two",
        `\${uuid}`,
      ]) {
        const refused = await play(folder, { QADADDY_RECORD_ID: id });
        assert.equal(refused.code, 1, id);
        assert.match(
          refused.printed,
          /Error: QADADDY_RECORD_ID cannot be used as an id\. It must have 6 characters or more/u,
          id
        );
      }
      assert.deepEqual(writesOf(site), [], "nothing was pressed");
    } finally {
      await site.stop();
    }
  }
);

const warnings = ({ printed }: { printed: string }) =>
  listOf(get(testIn(printed), "annotations"), "the notes").map(
    (note) => `${get(note, "type")}: ${get(note, "description")}`
  );

test(
  "rows without an id: the test presses the same number, and the report warns when there are more of them",
  { skip },
  async () => {
    const site = await listSite(
      `(r) => \`<li>\${r.name}<button onclick="press('x')">Open</button></li>\``,
      { around: '<p hidden><a>Open</a></p><ul id="list"></ul>' }
    );
    try {
      const { text } = await recordOnSite(site, (page) =>
        page.locator('li:has-text("Same") button >> nth=2').click()
      );
      const same = await play(makeProject(text), {}, ["--reporter=json"]);
      site.records.unshift({ id: uuid(99), name: "Same" });
      const more = await play(makeProject(text), {}, ["--reporter=json"]);

      assert.deepEqual([same.code, warnings(same)], [0, []]);
      assert.equal(more.code, 0);
      assert.match(
        warnings(more).join(","),
        /^warning: 5 elements look like this one, 4 in the recording\./u
      );
    } finally {
      await site.stop();
    }
  }
);

const page = (
  isAsking: boolean
) => `<button onclick="if (confirm('Delete Ann?')) fetch('/api/yes', { method: 'POST' })">Yes</button><button onclick="if (!confirm('Sure?')) fetch('/api/no', { method: 'POST' })">No</button>
    <button onclick="alert('Saved'); fetch('/api/alert', { method: 'POST' })">Tell</button><button onclick="${isAsking ? "if (!confirm('New?')) return;" : ""} fetch('/api/plain', { method: 'POST' })">Plain</button>`;

test(
  "questions of the browser get the answer the person gave, and one that was not asked before gets Cancel",
  { skip },
  async () => {
    let isAsking = false;
    const site = await listen((call, response) =>
      call.url.startsWith("/api/")
        ? json(response, {})
        : html(response, page(isAsking))
    );
    try {
      const { text, made } = await recordOnSite(site, async (tab) => {
        const answers = [true, false, true];
        tab.on("dialog", async (dialog) => {
          await sleep(1500);
          await (answers.shift() ? dialog.accept() : dialog.dismiss());
        });
        for (const name of ["Yes", "No", "Tell", "Plain"]) {
          await tab.getByRole("button", { name }).click();
          await until(
            () =>
              site.received.filter(({ method }) => method === "POST").length ===
              ["Yes", "No", "Tell", "Plain"].indexOf(name) + 1,
            name
          );
        }
      });
      assert.doesNotMatch(text, /Ann|Sure/u);
      assert.match(text, /Click \\"Yes\\", then press OK/u);
      const { code, printed } = await play(makeProject(text), {});
      assert.equal(code, 0, printed);
      assert.deepEqual(writesOf(site), made);

      isAsking = true;
      const asked = await play(makeProject(text), {});
      assert.equal(asked.code, 1);
      assert.match(asked.printed, /› Click "Plain"/u);
      assert.deepEqual(writesOf(site), made.slice(0, 3));
    } finally {
      await site.stop();
    }
  }
);

// ---------- calls with one name ----------

const recordPair = (site: Listening, api?: string) =>
  recordOnSite(
    site,
    async (tab) => {
      await tab.getByRole("button").click();
      await tab.getByText("Done").waitFor();
    },
    api
  );

// The browser test, run by the real Playwright on small sites whose calls come earlier or later than in the recording.
// One test has a time limit. The files start in the order of their names, so this one runs when most of the others are done.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, before, after } from "node:test";

import {
  SITE,
  entry,
  click,
  testOf,
  ID,
  NEW_ID,
  OLD,
  NEW,
} from "./browser-entries.ts";
import { SPEEDS, html, json, play, projectIn } from "./browser-project.ts";
import { stepsOf } from "./browser-shared.ts";
import { skip } from "./panel-page.ts";
import { listen } from "./proxy.ts";
import type { Listening } from "./proxy.ts";

let dir: string;

before(() => {
  dir = mkdtempSync(path.join(tmpdir(), "qadaddy-browser-"));
});
after(() => rmSync(dir, { recursive: true, force: true }));

const makeProject = (text: string): string => projectIn(dir, text);

// ---------- calls that come earlier or later than in the recording ----------

const timedSite = (broken = ""): Promise<Listening> => {
  const rooms = [OLD];
  const page = `<button onclick="fetch('/api/menu')">Menu</button><button onclick="${broken === "no write" ? "" : "fetch('/api/save', { method: 'POST' })"}">Save</button>
    <button onclick="fetch('/api/done', { method: 'POST' })">Done</button><button onclick="create()">Create</button><button onclick="remove(1)">Delete new</button><button onclick="remove(0)">Delete old</button><script>
    let rooms = [];
    const list = async () => { rooms = (await (await fetch('/api/rooms')).json()).data; };
    const create = async () => { await fetch('/api/rooms', { method: 'POST' }); await list(); };
    const remove = (at) => fetch('/api/rooms/' + rooms[at].id, { method: 'DELETE' });
    setTimeout(() => { list(); fetch('/api/search', { method: 'POST' }); }, 1000);
    setTimeout(() => fetch('/api/ping', { method: 'POST' }), 3000);
    setTimeout(() => fetch('/api/late', { method: 'POST' }), 7000);</script>`;
  return listen((call, response) => {
    if (call.url === "/sign-in") {
      html(response, page);
    } else if (call.method === "POST" && call.url === "/api/rooms") {
      setTimeout(() => {
        rooms.push(NEW);
        json(response, {}, 201);
      }, 1500);
    } else if (call.url === "/api/rooms") {
      json(response, { data: [...rooms] });
    } else if (call.url === "/api/search") {
      json(
        response,
        broken === "no field" ? {} : { hits: 1 },
        broken === "other status" ? 500 : 200
      );
    } else {
      json(response, {});
    }
  });
};

// As a person was recorded on it: the click came just before the lists, and the timers fell under clicks that have nothing to do with them.
const lists = [
  entry(1.02, "GET", "/api/rooms", { data: [OLD] }),
  entry(1.03, "POST", "/api/search", { hits: 1 }),
];
const TIMED = testOf(
  [
    entry(0.82, "GET", "/api/menu", {}),
    ...lists,
    entry(2.52, "POST", "/api/save", {}),
    entry(3.02, "POST", "/api/ping", {}),
    entry(4.02, "POST", "/api/done", {}),
    entry(7.02, "POST", "/api/late", {}),
  ],
  [click(0.8, "Menu"), click(2.5, "Save"), click(4, "Done")]
);

for (const [speed, env] of Object.entries(SPEEDS)) {
  test(
    `a ${speed} run passes on a page that makes calls on load and on timers, and does not wait for one that is far away`,
    { skip },
    async () => {
      const site = await timedSite();
      try {
        const startedAt = Date.now();
        const { code, printed } = await play(
          makeProject(TIMED),
          { BASE_URL: site.base, ...env },
          ["--reporter=json"]
        );

        assert.equal(code, 0, printed);
        assert.deepEqual(
          stepsOf(printed)
            .map(([title]) => title)
            .slice(1),
          ['Click "Menu"', 'Click "Save"', 'Click "Done"']
        );
        assert.ok(
          speed === "slow" || Date.now() - startedAt < 7000,
          `it took ${Date.now() - startedAt} ms`
        );
      } finally {
        await site.stop();
      }
    }
  );

  const BROKEN: Record<string, [name: string, message: RegExp]> = {
    "no write": ["Save", /no answer to POST .*\/api\/save/u],
    "other status": ["Menu", /Expected: 200\s+Received: 500/u],
    "no field": ["Menu", /"hits is missing"/u],
  };
  for (const [broken, [name, message]] of Object.entries(BROKEN)) {
    test(
      `a ${speed} run on that page still fails at the right step when there is ${broken}`,
      { skip },
      async () => {
        const site = await timedSite(broken);
        try {
          const { code, printed } = await play(makeProject(TIMED), {
            BASE_URL: site.base,
            ...env,
          });

          assert.equal(code, 1);
          assert.match(printed, new RegExp(`› Click "${name}"`, "u"));
          assert.match(printed, message);
        } finally {
          await site.stop();
        }
      }
    );
  }

  test(
    `a ${speed} run takes an id from the answer after the write, not from the one that the page loads by itself`,
    { skip },
    async () => {
      const site = await timedSite();
      const rooms = `/api/rooms/${ID}`;
      const made = [
        ...lists,
        entry(5, "POST", "/api/rooms", {}, { status: 201, time: 1500 }),
        entry(6.6, "GET", "/api/rooms", {
          data: [OLD, { id: NEW_ID.replace("9f", "8a"), name: "New" }],
        }),
        entry(9, "DELETE", `/api/rooms/${NEW_ID.replace("9f", "8a")}`, {}),
      ];
      try {
        const created = await play(
          makeProject(
            testOf(made, [click(4.9, "Create"), click(8.9, "Delete new")])
          ),
          { BASE_URL: site.base, ...env }
        );
        assert.equal(created.code, 0, created.printed);

        // An id of the list that the page loads by itself, recorded under the click that came just before it.
        const loaded = [
          entry(0.82, "GET", "/api/menu", {}),
          ...lists,
          entry(5, "DELETE", rooms, {}),
        ];
        const deleted = await play(
          makeProject(
            testOf(loaded, [click(0.8, "Menu"), click(4.9, "Delete old")])
          ),
          { BASE_URL: site.base, ...env }
        );
        assert.equal(deleted.code, 0, deleted.printed);
        assert.deepEqual(
          site.received
            .filter(({ method }) => method === "DELETE")
            .map(({ url }) => url),
          [`/api/rooms/${NEW_ID}`, rooms]
        );
      } finally {
        await site.stop();
      }
    }
  );
}

const every = (seconds: number, calls: string) =>
  `<script>setInterval(() => { ${calls} }, ${seconds * 1000});</script>`;

// The sign-in leads to a page that reads and notes something every 12 seconds. The clicks came right before the timer fired. The page
// before it notes the same thing every 5 seconds, and on the new page a button does.
const homeSite = (isBroken = false): Promise<Listening> => {
  const note = "fetch('/api/note', { method: 'POST' })";
  return listen((call, response) => {
    if (call.url.startsWith("/api/")) {
      json(response, {});
    } else if (call.url === "/home") {
      html(
        response,
        `<button onclick="fetch('/api/menu')">Menu</button><button onclick="fetch('/api/more')">More</button><button onclick="${isBroken ? "" : note}">Note</button>${every(12, "fetch('/api/unread')")}`
      );
    } else {
      html(
        response,
        `<button onclick="fetch('/api/sign-in', { method: 'POST' }).then(() => { location.href = '/home'; })">Sign in</button>${every(5, note)}`
      );
    }
  });
};
const atHome = (seconds: number, name: string) => ({
  ...click(seconds, name),
  page: `${SITE}/home`,
});
const HOME = testOf(
  [
    ...[5, 10].map((seconds) => entry(seconds, "POST", "/api/note", {})),
    entry(13, "POST", "/api/sign-in", {}),
    ...[25.3, 37.3, 49.3, 61.3].map((seconds) =>
      entry(seconds, "GET", "/api/unread", {})
    ),
    entry(49.28, "GET", "/api/menu", {}),
    entry(61.28, "GET", "/api/more", {}),
    entry(70, "POST", "/api/note", {}),
  ],
  [
    click(12.9, "Sign in"),
    atHome(49.27, "Menu"),
    atHome(61.27, "More"),
    atHome(69.9, "Note"),
  ]
);

for (const [speed, env] of Object.entries(SPEEDS)) {
  test(
    `a ${speed} run does not wait for a timer of the page behind the sign-in that fired right after a click, and still checks what a click there makes`,
    { skip },
    async () => {
      const [site, broken] = await Promise.all([homeSite(), homeSite(true)]);
      const folder = makeProject(HOME);
      try {
        const { code, printed } = await play(folder, {
          BASE_URL: site.base,
          ...env,
        });
        assert.equal(code, 0, printed);
        assert.doesNotMatch(HOME, /api\/unread/u);

        const failed = await play(folder, { BASE_URL: broken.base, ...env });
        assert.equal(failed.code, 1);
        assert.match(failed.printed, /› Click "Note"/u);
        assert.match(failed.printed, /no answer to POST .*\/api\/note/u);
      } finally {
        await Promise.all([site.stop(), broken.stop()]);
      }
    }
  );
}

test(
  "a list that is read after one write, while another write is still under way, is taken as it comes",
  { skip },
  async () => {
    const site = await listen((call, response) => {
      if (call.url === "/sign-in") {
        html(
          response,
          `<button onclick="go()">Create</button><button onclick="fetch('/api/rooms/' + room)">Show</button><script>let room;
      const go = async () => { const created = fetch('/api/create', { method: 'POST' }); fetch('/api/audit', { method: 'POST' }); await created; room = (await (await fetch('/api/rooms')).json()).data[0].id; };</script>`
        );
      } else if (call.url === "/api/audit") {
        setTimeout(() => json(response, {}), 1500);
      } else {
        json(
          response,
          call.url === "/api/rooms" ? { data: [{ ...NEW, name: "Hall" }] } : {}
        );
      }
    });
    const made = [
      entry(3, "POST", "/api/create", {}, { body: { name: "Hall" } }),
      entry(3.01, "POST", "/api/audit", {}, { time: 1500 }),
      entry(3.05, "GET", "/api/rooms", { data: [{ ...OLD, name: "Hall" }] }),
      entry(9, "GET", `/api/rooms/${ID}`, {}),
    ];
    try {
      const { code, printed } = await play(
        makeProject(testOf(made, [click(2.9, "Create"), click(8.9, "Show")])),
        { BASE_URL: site.base }
      );

      assert.equal(code, 0, printed);
    } finally {
      await site.stop();
    }
  }
);

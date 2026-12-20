// `qadaddy run --browser --visual` with the real Playwright against small pages that each do one thing: what is covered, what is a
// difference, and how a new look is taken over. The demo site is in visual.spec.ts. Run alone:
//   node --test tests/visual-pages.spec.ts

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

import type { RecordedAction } from "../../extension/lib/types.ts";
import { ID, SITE, action, click, entry, role } from "./browser-entries.ts";
import { html, json } from "./browser-project.ts";
import { skip } from "./panel-page.ts";
import { listen } from "./proxy.ts";
import type { Listening } from "./proxy.ts";
import {
  UPDATE,
  picturesOf,
  projectWith,
  recordingOf,
  runVisual,
} from "./visual-shared.ts";

const ON = `chromium-${process.platform}.png`;
let dir: string;
before(() => {
  dir = mkdtempSync(path.join(tmpdir(), "qadaddy-visual-"));
});
after(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A site that answers each address with the page that `pageOf` gives for it. */
const siteOf = (pageOf: (url: string) => string): Promise<Listening> =>
  listen((call, response) => html(response, pageOf(call.url)));
/** A small number of digits or letters that is another one in each run. */
const aNumber = (): string => String(1e9 + Math.floor(Math.random() * 1e9));
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const aToken = (length: number): string =>
  Array.from(
    { length },
    () => LETTERS[Math.floor(Math.random() * LETTERS.length)]
  ).join("");
const STYLE = "<style>body { font: 16px Arial, sans-serif }</style>";

// ---------- covered ----------

const ids = (): string => {
  const id = randomUUID();
  return `${STYLE}
    <h1>Room ${id}, short ${id.slice(0, 8)}</h1>
    <p>Number ${aNumber()}, made ${new Date().toISOString()}, key qad_${id.replaceAll("-", "").slice(0, 20)}</p>
    <p>Token ${aToken(32)}, the same one cut off: ${id.slice(0, 5)}7&hellip; or k9${aToken(4)}...</p>
    <label>Id <input value="${id}"></label>
    <label>Search <input placeholder="like ${id}"></label>
    <label>Old <input type="password" value="${"x".repeat(1 + Math.floor(Math.random() * 12))}"></label>
    <textarea>${id}</textarea>
    <select><option>${id}</option></select>
    <iframe src="/frame"></iframe>
    <div id="shadow"></div>
    <ul>${Array.from({ length: 50 }, () => `<li>${randomUUID()} <b>free</b></li>`).join("")}</ul>
    <button>Save</button>
    <script>document.querySelector("#shadow").attachShadow({ mode: "open" }).innerHTML = "<i>in a part ${id}</i>"; document.querySelector("h1").append(" made of two texts: ", "${id.slice(0, 5)}7", "\\u2026");</script>`;
};

test(
  "ids and times that are new in each run are covered: in text, fields, a frame, a part of its own and a list of 50 rows",
  { skip },
  async () => {
    const site = await siteOf((url) =>
      url === "/frame" ? `<p>In a frame: ${randomUUID()}</p>` : ids()
    );
    const folder = projectWith(dir, { a: recordingOf([click(2, "Save")]) });
    try {
      const env = { BASE_URL: site.base };

      const first = await runVisual(folder, ["a.har.json"], env);
      const made = picturesOf(folder, "a");
      const later = [
        await runVisual(folder, ["a.har.json"], env),
        await runVisual(folder, ["a.har.json"], env),
      ];

      assert.equal(first.code, 1, first.stdout);
      assert.match(first.stderr, /^qadaddy: 1 new picture, /u);
      assert.deepEqual(Object.keys(made), [`01-sign-in-end-${ON}`]);
      for (const { code, stdout, stderr } of later) {
        assert.deepEqual([code, stderr], [0, ""], stdout);
      }
      assert.deepEqual(picturesOf(folder, "a"), made);
    } finally {
      await site.stop();
    }
  }
);

const PASSWORD_FIELD: RecordedAction = action("fill", 1, {
  element: { tag: "input", name: "Password" },
  field: "password",
  isPassword: true,
  locator: { by: "label", name: "Password" } as const,
});

test(
  "the value of a variable is covered also where the page repeats it, so another password gives the same picture",
  { skip },
  async () => {
    const site = await siteOf(
      () =>
        `${STYLE}<label>Password <input type="password" oninput="echo.textContent = 'You typed ' + this.value + ', is it right?'; other.value = this.value"></label>
        <p id="echo"></p><input id="other"><button>Save</button>`
    );
    const folder = projectWith(dir, {
      a: recordingOf([PASSWORD_FIELD, click(2, "Save")]),
    });
    try {
      const codes: unknown[] = [];
      for (const secret of ["plain words", "iii", "WWWW.$&(+ more"]) {
        const { code } = await runVisual(folder, ["a.har.json"], {
          BASE_URL: site.base,
          QADADDY_PASSWORD: secret,
        });
        codes.push(code);
      }

      assert.deepEqual(codes, [1, 0, 0]);
    } finally {
      await site.stop();
    }
  }
);

test(
  "a picture changes nothing in the page: a later step still finds the row by its id, and the page has its own words again",
  { skip },
  async () => {
    const id = randomUUID();
    const site = await listen((call, response) => {
      if (call.url === "/api/rooms") {
        json(response, { data: { id } }, 201);
      } else if (call.url.startsWith("/api/")) {
        json(response, { ok: true });
      } else {
        html(
          response,
          `${STYLE}<button onclick="fetch('/api/rooms', { method: 'POST' }).then(() => { list.hidden = false; history.pushState({}, '', '/rooms'); })">Create</button>
          <ul id="list" hidden><li>Room ${id} <button onclick="fetch('/api/seen?' + this.parentNode.firstChild.data.trim().replace(' ', '_') + (document.querySelector('[data-qadaddy-covered]') ? '-covered' : '')); history.pushState({}, '', '/room')">Open</button></li></ul>
          <input value="${id}">`
        );
      }
    });
    const folder = projectWith(dir, {
      a: recordingOf(
        [
          click(2.9, "Create"),
          { ...click(5, "Menu"), page: `${SITE}/rooms` },
          {
            ...click(8.9, "Open"),
            page: `${SITE}/rooms`,
            row: {
              rows: [{ kind: "li", in: "text", id: ID }],
              locator: role("button", "Open"),
            },
          },
          { ...click(12, "Open"), page: `${SITE}/room` },
        ].filter(({ element }) => element.name !== "Menu"),
        [entry(3, "POST", "/api/rooms", { data: { id: ID } }, { status: 201 })]
      ),
    });
    try {
      const { stderr, stdout } = await runVisual(folder, ["a.har.json"], {
        BASE_URL: site.base,
      });

      assert.match(stderr, /^qadaddy: 3 new pictures, /u, stdout);
      assert.deepEqual(Object.keys(picturesOf(folder, "a")).toSorted(), [
        `01-sign-in-${ON}`,
        `02-rooms-${ON}`,
        `03-room-end-${ON}`,
      ]);
      assert.deepEqual(
        new Set(
          site.received
            .map(({ url }) => url)
            .filter((url) => url.startsWith("/api/seen"))
        ),
        new Set([`/api/seen?Room_${id}`])
      );
    } finally {
      await site.stop();
    }
  }
);

test(
  "a text that a person can edit is not changed, because the page could save it: an id in it is covered by a box",
  { skip },
  async () => {
    const site = await listen((call, response) => {
      if (call.url.startsWith("/api/")) {
        json(response, { ok: true });
        return;
      }
      html(
        response,
        `${STYLE}<div id="note" contenteditable><b>See ${randomUUID()}</b></div><button>Save</button>
        <script>new MutationObserver(() => fetch("/api/save", { method: "POST", body: note.textContent })).observe(note, { characterData: true, childList: true, subtree: true });</script>`
      );
    });
    const folder = projectWith(dir, { a: recordingOf([click(2, "Save")]) });
    try {
      const codes: unknown[] = [];
      for (let run = 1; run <= 2; run += 1) {
        const { code } = await runVisual(folder, ["a.har.json"], {
          BASE_URL: site.base,
        });
        codes.push(code);
      }

      assert.deepEqual(codes, [1, 0]);
      assert.deepEqual(
        site.received.filter(({ url }) => url === "/api/save"),
        []
      );
    } finally {
      await site.stop();
    }
  }
);

// ---------- a difference ----------

const page = ({
  color = "#0a5",
  gap = 0,
  button = "Delete",
  rows = 1,
  tick = "",
} = {}) =>
  `${STYLE}<h1>Rooms</h1><p style="color: ${color}; margin-left: ${gap}px">Boardroom</p>
  <input type="checkbox" value="${randomUUID()}" ${tick}>
  ${button === "" ? "" : `<button>${button}</button>`}<button>Save</button>${"<p>Row</p>".repeat(rows)}`;

test(
  "a changed color, a missing button, a changed tick, a moved box and a page of another size are red, and only --update-snapshots takes the new look over",
  { skip },
  async () => {
    let shown = page();
    const site = await siteOf(() => shown);
    const folder = projectWith(dir, { a: recordingOf([click(2, "Save")]) });
    const run = (more: string[] = []) =>
      runVisual(folder, ["a.har.json", ...more], { BASE_URL: site.base });
    try {
      await run();
      const baseline = picturesOf(folder, "a");
      for (const changed of [
        page({ color: "#05a" }),
        page({ button: "" }),
        page({ tick: "checked" }),
        page({ gap: 6 }),
        page({ rows: 60 }),
      ]) {
        shown = changed;
        const { code, stdout, stderr } = await run(["--", "--retries=1"]);

        assert.equal(code, 1, changed);
        assert.match(stdout, /toHaveScreenshot/u);
        assert.match(
          stderr,
          /^qadaddy: 2 pictures look different\. [^\n]*-diff\.png:\n(?:qadaddy: {3}\.qadaddy\/results\/\S+-diff\.png\n){2}qadaddy: Is the new look right\? Then take it over with: BASE_URL='\.\.\.' npx qadaddy run --browser --visual a\.har\.json -- --retries=1 --update-snapshots\n$/u
        );
        assert.deepEqual(picturesOf(folder, "a"), baseline);
      }

      const accepted = await run(UPDATE);
      const next = await run();

      assert.equal(accepted.code, 0, accepted.stdout);
      assert.match(accepted.stderr, /^qadaddy: 1 picture replaced\. /u);
      assert.notDeepEqual(picturesOf(folder, "a"), baseline);
      assert.deepEqual([next.code, next.stderr], [0, ""]);
    } finally {
      await site.stop();
    }
  }
);

test(
  "a picture that is missing is never green, also not with retries",
  { skip },
  async () => {
    const site = await siteOf(() => page());
    const folder = projectWith(dir, { a: recordingOf([click(2, "Save")]) });
    try {
      const { code, stdout } = await runVisual(
        folder,
        ["a.har.json", "--", "--retries=3"],
        { BASE_URL: site.base, CI: "1" }
      );

      assert.equal(code, 1);
      assert.match(stdout, /1 failed/u);
      assert.doesNotMatch(stdout, /flaky|Retry #/u);
    } finally {
      await site.stop();
    }
  }
);

test(
  "a clock is a difference, until cover.css beside the pictures hides it",
  { skip },
  async () => {
    const site = await siteOf(
      () =>
        `${STYLE}<h1>Rooms</h1><p class="clock">${process.hrtime.bigint() % 100_000n} to go</p><button>Save</button>`
    );
    const folder = projectWith(dir, { a: recordingOf([click(2, "Save")]) });
    const run = async (more: string[] = []): Promise<unknown> => {
      const { code } = await runVisual(folder, ["a.har.json", ...more], {
        BASE_URL: site.base,
      });
      return code;
    };
    try {
      const bare = [await run(), await run()];
      writeFileSync(
        path.join(folder, "a.har.json-pictures/cover.css"),
        ".clock { visibility: hidden }"
      );
      const covered = [await run(UPDATE), await run(), await run()];

      assert.deepEqual(
        [bare, covered],
        [
          [1, 1],
          [0, 0, 0],
        ]
      );
    } finally {
      await site.stop();
    }
  }
);

// ---------- pages ----------

test(
  "a second tab has no picture, and what stands in it makes no difference",
  { skip },
  async () => {
    const site = await siteOf((url) =>
      url === "/tab"
        ? `<h1 style="margin-left: ${aNumber().slice(-2)}px">${aNumber().slice(-4)}</h1>`
        : `${STYLE}<h1>Rooms</h1><button onclick="window.open('/tab')">Print</button>`
    );
    const folder = projectWith(dir, { a: recordingOf([click(2, "Print")]) });
    try {
      const codes = [];
      for (let run = 1; run <= 3; run += 1) {
        const { code, stdout } = await runVisual(folder, ["a.har.json"], {
          BASE_URL: site.base,
        });
        codes.push(code);
        assert.doesNotMatch(stdout, /Timeout|timeout/u);
      }

      assert.deepEqual(codes, [1, 0, 0]);
      assert.deepEqual(Object.keys(picturesOf(folder, "a")), [
        `01-sign-in-end-${ON}`,
      ]);
    } finally {
      await site.stop();
    }
  }
);

test(
  "a test that fails before the picture takes none, and says nothing about pictures",
  { skip },
  async () => {
    const site = await siteOf(() => `${STYLE}<h1>Out of order</h1>`);
    const folder = projectWith(dir, {
      a: recordingOf([PASSWORD_FIELD, click(2, "Save")]),
    });
    try {
      const { code, stderr } = await runVisual(folder, ["a.har.json"], {
        BASE_URL: site.base,
        QADADDY_PASSWORD: "x",
      });

      assert.deepEqual([code, stderr], [1, ""]);
      assert.equal(existsSync(path.join(folder, "a.har.json-pictures")), false);
    } finally {
      await site.stop();
    }
  }
);

test(
  "two recordings of one page in one run have pictures of their own",
  { skip },
  async () => {
    const site = await siteOf(() => page());
    const one = recordingOf([click(2, "Save")]);
    const folder = projectWith(dir, { a: one, b: one });
    const files = ["a.har.json", "b.har.json"];
    try {
      const first = await runVisual(folder, files, { BASE_URL: site.base });
      const second = await runVisual(folder, files, { BASE_URL: site.base });

      assert.match(first.stderr, /^qadaddy: 2 new pictures, /u);
      assert.deepEqual([second.code, second.stderr], [0, ""]);
      for (const name of ["a", "b"]) {
        assert.equal(Object.keys(picturesOf(folder, name)).length, 1);
      }
    } finally {
      await site.stop();
    }
  }
);

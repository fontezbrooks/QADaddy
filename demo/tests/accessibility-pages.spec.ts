// `qadaddy run --browser --accessibility` with the real Playwright and the real axe on small pages: what is new, known or gone, and how a
// place is named when a page is not quite the same again. The demo site is in accessibility.spec.ts. Run alone:
//   node --test tests/accessibility-pages.spec.ts

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

import {
  ACCEPT,
  FIELD,
  GOOD_FIELD,
  ICON,
  check,
  knownIn,
  knownText,
  newIn,
  pageOf,
  siteOf,
} from "./accessibility-shared.ts";
import { SITE, click } from "./browser-entries.ts";
import { html } from "./browser-project.ts";
import { skip } from "./panel-page.ts";
import { listen } from "./proxy.ts";
import { picturesOf, projectWith, recordingOf } from "./visual-shared.ts";

let dir: string;
before(() => {
  dir = mkdtempSync(path.join(tmpdir(), "qadaddy-accessibility-"));
});
after(() => {
  rmSync(dir, { recursive: true, force: true });
});

const onPage = (page: string, recorded: ReturnType<typeof click>) => ({
  ...recorded,
  page: `${SITE}${page}`,
});
const link = (to: string, name: string): string =>
  `<button onclick="location.href='${to}'">${name}</button>`;
const savedOnce = (): string =>
  projectWith(dir, { rooms: recordingOf([click(1, "Save")]) });

test(
  "a page without problems is green on the first run, and no file is written",
  { skip },
  async () => {
    const site = await siteOf(() => pageOf(GOOD_FIELD));
    try {
      const folder = savedOnce();

      const { code, stdout, stderr } = await check(folder, site);

      assert.equal(code, 0, stdout);
      assert.equal(stderr, "");
      assert.doesNotMatch(stdout, /ccessibility/u);
      assert.equal(knownText(folder), null);
    } finally {
      await site.stop();
    }
  }
);

test(
  "a new problem is red, accepted it is green, a second one is red and the only one named, and one that is repaired is named as gone and not red",
  { skip },
  async () => {
    let content = FIELD;
    const site = await siteOf(() => pageOf(content));
    try {
      const folder = savedOnce();

      const first = await check(folder, site);
      const untouched = knownText(folder);
      const accepted = await check(folder, site, [ACCEPT]);
      const known = knownText(folder);
      const again = await check(folder, site);
      content = FIELD + ICON;
      const second = await check(folder, site);
      content = GOOD_FIELD;
      const repaired = await check(folder, site);

      assert.equal(first.code, 1);
      assert.deepEqual(newIn(first), [
        ["/sign-in", "label", "main form input"],
      ]);
      assert.match(
        first.stdout,
        /label: Form elements must have labels\n.*https:\/\/dequeuniversity\.com\/rules\/axe\/[\d.]+\/label\n.*main form input\n.*body > main > form:nth-child\(2\) > input\n/u
      );
      assert.match(first.stdout, /--accept-problems/u);
      assert.equal(untouched, null);
      assert.equal(accepted.code, 0, accepted.stdout);
      assert.deepEqual(knownIn(folder), [
        ["/sign-in", "label", "main form input", 1],
      ]);
      assert.equal(again.code, 0, again.stdout);
      assert.equal(second.code, 1);
      assert.deepEqual(newIn(second), [
        ["/sign-in", "button-name", "main button"],
      ]);
      assert.equal(repaired.code, 0, repaired.stdout);
      assert.match(
        repaired.stdout,
        /1 known problem is gone.*rooms\.har\.json-accessibility\.json.*\n.*\/sign-in {2}label {2}main form input/u
      );
      assert.equal(knownText(folder), known);
    } finally {
      await site.stop();
    }
  }
);

test(
  "each page is looked at before it is left, and the last one at the end. A page that comes back names its problem once",
  { skip },
  async () => {
    const site = await siteOf((url) =>
      url.startsWith("/rooms")
        ? pageOf(ICON + link("/sign-in", "Back"))
        : pageOf(FIELD + link(`/rooms/${randomUUID()}`, "Next"))
    );
    try {
      const folder = projectWith(dir, {
        rooms: recordingOf([
          onPage("/sign-in", click(1, "Next")),
          onPage(`/rooms/${randomUUID()}`, click(3, "Back")),
          onPage("/sign-in", click(5, "Save")),
        ]),
      });

      const red = await check(folder, site);
      const accepted = await check(folder, site, [ACCEPT]);
      const green = await check(folder, site);

      assert.deepEqual(newIn(red), [
        ["/sign-in", "label", "main form input"],
        ["/rooms/*", "button-name", "main button"],
      ]);
      assert.deepEqual([accepted.code, green.code], [0, 0], green.stdout);
      assert.deepEqual(knownIn(folder), [
        ["/rooms/*", "button-name", "main button", 1],
        ["/sign-in", "label", "main form input", 1],
      ]);
    } finally {
      await site.stop();
    }
  }
);

test(
  "a page that changes without a new address is looked at as it is at the end, with what a click opened",
  { skip },
  async () => {
    const site = await siteOf(() =>
      pageOf(
        `<div id="here"></div><button onclick="here.innerHTML = '<form><input></form>'">Add</button>`
      )
    );
    try {
      const folder = projectWith(dir, {
        rooms: recordingOf([click(1, "Save"), click(2, "Add")]),
      });

      const red = await check(folder, site);

      assert.deepEqual(newIn(red), [["/sign-in", "label", "main form input"]]);
    } finally {
      await site.stop();
    }
  }
);

test(
  "a frame of the site is looked into, and one of another site is not, because it is not this site that can repair it",
  { skip },
  async () => {
    const inner = `<html lang="en"><title>Inside</title><main>${FIELD}</main></html>`;
    const other = await siteOf(() => inner);
    const site = await siteOf((url) =>
      url === "/inside"
        ? inner
        : pageOf(
            `<iframe title="Own" src="/inside"></iframe><iframe title="Other" src="${other.base}/"></iframe>`
          )
    );
    try {
      const folder = savedOnce();

      const red = await check(folder, site);
      const accepted = await check(folder, site, [ACCEPT]);
      const green = await check(folder, site);

      assert.ok(other.received.length > 0, "the other frame was there");
      assert.deepEqual(newIn(red), [
        ["/sign-in", "label", "main iframe >> main form input"],
      ]);
      assert.deepEqual([accepted.code, green.code], [0, 0], green.stdout);
    } finally {
      await site.stop();
      await other.stop();
    }
  }
);

test(
  "other ids, other names, other texts and 5 rows in place of 3 are the same known problem, and a field that the rows did not have is new",
  { skip },
  async () => {
    let rows = 3;
    let more = "";
    const list = (): string =>
      Array.from({ length: rows }, () => {
        const id = randomUUID();
        return `<li id="row-${id}" class="r${id.slice(0, 8)}"><span>Room ${id}</span><input id="${id}" name="n-${id}" value="${id}">${more}</li>`;
      }).join("");
    const site = await siteOf(() =>
      pageOf(
        `${rows === 3 ? "" : '<div role="status">Saved</div>'}<ul>${list()}</ul>`
      )
    );
    try {
      const folder = savedOnce();

      await check(folder, site, [ACCEPT]);
      const known = knownText(folder);
      rows = 5;
      const longer = await check(folder, site);
      rows = 1;
      const shorter = await check(folder, site);
      more = '<input type="checkbox">';
      const red = await check(folder, site);

      assert.deepEqual(knownIn(folder), [
        ["/sign-in", "label", "main ul li input", 1],
      ]);
      assert.deepEqual([longer.code, shorter.code], [0, 0], longer.stdout);
      assert.doesNotMatch(longer.stdout + shorter.stdout, /ccessibility/u);
      assert.equal(red.code, 1);
      assert.match(
        red.stdout,
        /main ul li input \(2 like this one, 1 known\)/u
      );
      assert.equal(knownText(folder), known);
    } finally {
      await site.stop();
    }
  }
);

test(
  "what axe is not sure about is counted in one line and is never red",
  { skip },
  async () => {
    const site = await siteOf(() =>
      pageOf(
        '<p style="background: linear-gradient(#000, #fff); color: #777">On a picture</p>'
      )
    );
    try {
      const folder = savedOnce();

      const { code, stdout } = await check(folder, site);

      assert.equal(code, 0, stdout);
      assert.equal(
        stdout.split("\n").filter((line) => /ccessibility/u.test(line)).length,
        1
      );
      assert.match(
        stdout,
        /^Accessibility: axe is not sure about 1 place\. A person has to look there\.$/mu
      );
    } finally {
      await site.stop();
    }
  }
);

test(
  "a test that fails before the last page writes no file, and a file that is there stays as it is",
  { skip },
  async () => {
    let content = FIELD;
    const site = await siteOf(() => pageOf(content));
    try {
      const folder = savedOnce();
      content = `${FIELD}<style>main > button { display: none }</style>`;

      const stopped = await check(folder, site, [ACCEPT]);
      const none = knownText(folder);
      content = FIELD;
      await check(folder, site, [ACCEPT]);
      const known = knownText(folder);
      content = `${ICON}<style>main > button { display: none }</style>`;
      const later = await check(folder, site, [ACCEPT]);

      assert.deepEqual([stopped.code, later.code], [1, 1]);
      assert.equal(none, null);
      assert.notEqual(known, null);
      assert.equal(knownText(folder), known);
    } finally {
      await site.stop();
    }
  }
);

test(
  "with --visual both are checked: a picture is the same with the scan beside it, and each of the two can be red alone",
  { skip },
  async () => {
    let content = FIELD;
    const site = await siteOf(() => pageOf(content));
    try {
      const folder = savedOnce();

      const first = await check(folder, site, [
        "--visual",
        ACCEPT,
        "--",
        "--update-snapshots",
      ]);
      const made = picturesOf(folder, "rooms");
      const green = await check(folder, site, ["--visual"]);
      content = FIELD.replace("<input", '<input role="switch"');
      const problem = await check(folder, site, ["--visual"]);
      content = FIELD.replace("<input", '<input style="margin: 9px"');
      const look = await check(folder, site, ["--visual"]);

      assert.equal(first.code, 0, first.stdout);
      assert.equal(Object.keys(made).length, 1);
      assert.equal(green.code, 0, green.stdout);
      assert.deepEqual([problem.code, look.code], [1, 1]);
      assert.ok(newIn(problem).length > 0);
      assert.doesNotMatch(problem.stderr, /looks different/u);
      assert.deepEqual(newIn(look), []);
      assert.match(look.stderr, /1 picture looks different/u);
    } finally {
      await site.stop();
    }
  }
);

test(
  "the scan changes nothing in the page and makes it send no call",
  { skip },
  async () => {
    const styles = await listen((_, response) => {
      response.writeHead(200, { "Content-Type": "text/css" }).end("p{}");
    });
    // The click comes after the scan of its page. Then the page tells what it has seen until now.
    const site = await listen((call, response) =>
      html(
        response,
        call.method === "POST"
          ? ""
          : pageOf(
              `${FIELD}<p>Text</p>${link("/rooms", "Next")}`,
              `<link rel="stylesheet" href="${styles.base}/a.css"><script>
                const seen = [];
                addEventListener("DOMContentLoaded", () => {
                  new MutationObserver((all) => { for (const { type } of all) seen.push(type); }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
                  for (const type of ["scroll", "focusin", "blur", "resize"]) addEventListener(type, () => seen.push(type), true);
                });
                addEventListener("pointerdown", () => fetch("/seen", { method: "POST", keepalive: true, body: JSON.stringify({ isScanned: "axe" in window, seen }) }), true);
              </script>`
            )
      )
    );
    try {
      const folder = projectWith(dir, {
        rooms: recordingOf([
          onPage("/sign-in", click(1, "Next")),
          onPage("/rooms", click(3, "Save")),
        ]),
      });

      await check(folder, site);

      const told = site.received
        .filter(({ url }) => url === "/seen")
        .map(({ body }) => body);
      assert.equal(told[0], '{"isScanned":true,"seen":[]}');
      assert.deepEqual(
        site.received.map(({ method, url }) => `${method} ${url}`).slice(0, 3),
        ["GET /sign-in", "POST /seen", "GET /rooms"]
      );
      assert.equal(styles.received.length, 2);
    } finally {
      await site.stop();
      await styles.stop();
    }
  }
);

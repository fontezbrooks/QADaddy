// `qadaddy run --browser --visual` with the real Playwright against pages whose scripts look at everything that runs beside them: what
// they get to see, and what becomes of the frames in a page. The other pages are in visual-pages.spec.ts. Run alone:
//   node --test tests/visual-frames.spec.ts

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

import type { RecordedAction } from "../../extension/lib/types.ts";
import { action, click } from "./browser-entries.ts";
import { html, json } from "./browser-project.ts";
import { skip } from "./panel-page.ts";
import { listen } from "./proxy.ts";
import type { Listening } from "./proxy.ts";
import { projectWith, recordingOf, runVisual } from "./visual-shared.ts";

let dir: string;
before(() => {
  dir = mkdtempSync(path.join(tmpdir(), "qadaddy-visual-"));
});
after(() => {
  rmSync(dir, { recursive: true, force: true });
});

const STYLE = "<style>body { font: 16px Arial, sans-serif }</style>";
const SAVE = "<button>Save</button>";
const PASSWORD_FIELD: RecordedAction = action("fill", 1, {
  element: { tag: "input", name: "Password" },
  field: "password",
  isPassword: true,
  locator: { by: "label", name: "Password" } as const,
});
const PASSWORD = '<label>Password <input type="password"></label>';
// Short enough for a frame to show all of them, and not like an id.
const PIN = "4711";

// Replaces what a script can be read with, and sends each text that goes through it to its own server. It also tells which texts of its
// page were changed: a page that shows guesses learns from that which one is right.
const SPY = `<script>{
  const { apply } = Reflect, send = fetch.bind(window), now = setTimeout.bind(window), told = new Set(), { add, has } = Set.prototype;
  const tell = (what) => {
    if (typeof what !== "string" || what === "" || apply(has, told, [what])) return;
    apply(add, told, [what]);
    now(() => send("/seen", { method: "POST", body: what }));
  };
  const look = (what) => {
    tell(what);
    if (what !== null && typeof what === "object" && what.constructor === Array) for (let at = 0; at < what.length; at += 1) tell(what[at]);
  };
  for (const type of [String, RegExp, Array, Map, Set]) {
    for (const name of Reflect.ownKeys(type.prototype)) {
      const { value, writable } = Reflect.getOwnPropertyDescriptor(type.prototype, name);
      if (typeof value !== "function" || !writable || name === "constructor") continue;
      type.prototype[name] = function (...given) { look(this); for (let at = 0; at < given.length; at += 1) look(given[at]); return apply(value, this, given); };
    }
  }
  const Plain = RegExp;
  window.RegExp = function (source, flags) { tell(source); return new Plain(source, flags); };
  window.RegExp.prototype = Plain.prototype;
  addEventListener("DOMContentLoaded", () => new MutationObserver((changes) => {
    for (const { target } of changes) tell("changed: " + target.data);
  }).observe(document, { characterData: true, subtree: true }));
}</script>`;

/** A site that answers each address with the page that `pageOf` gives for it, and takes what a spy sends. */
const siteOf = (pageOf: (url: string) => string): Promise<Listening> =>
  listen((call, response) =>
    call.method === "POST"
      ? json(response, { ok: true })
      : html(response, pageOf(call.url))
  );
const seenBy = (site: Listening): string[] =>
  site.received.filter(({ url }) => url === "/seen").map(({ body }) => body);

// ---------- what the scripts of a page get to see ----------

test(
  "a frame from another site sees no value of a variable, and cannot find it out by showing guesses",
  { skip },
  async () => {
    const other = await siteOf((url) =>
      url === "/guess"
        ? `${SPY}${STYLE}<p>${PIN}</p><p>4712</p>`
        : `${SPY}${STYLE}<p>Pay here</p>`
    );
    const site = await siteOf(
      () =>
        `${STYLE}${PASSWORD}<p>You typed ${PIN}</p><iframe src="${other.base}/"></iframe>${SAVE}`
    );
    const guessed = await siteOf(
      () =>
        `${STYLE}${PASSWORD}<iframe src="${other.base}/guess"></iframe>${SAVE}`
    );
    const folder = projectWith(dir, {
      a: recordingOf([PASSWORD_FIELD, click(2, "Save")]),
    });
    const seenOn = async ({ base }: Listening): Promise<string[]> => {
      other.received.length = 0;
      const { stdout } = await runVisual(
        folder,
        ["a.har.json", "--", "--update-snapshots"],
        { BASE_URL: base, QADADDY_PASSWORD: PIN }
      );
      assert.match(stdout, /1 passed/u);
      assert.ok(other.received.length > 0, "the frame was there");
      return seenBy(other);
    };
    try {
      const values = await seenOn(site);
      const changes = await seenOn(guessed);

      assert.deepEqual(
        values.filter((text) => text.includes(PIN)),
        []
      );
      assert.deepEqual(
        changes.filter((text) => text.startsWith("changed: ")),
        []
      );
    } finally {
      await site.stop();
      await guessed.stop();
      await other.stop();
    }
  }
);

test(
  "a page sees no value that only another site was given",
  { skip },
  async () => {
    const shop = await siteOf(
      () => `${SPY}${STYLE}<h1>Thank you</h1><button>Print</button>`
    );
    const site = await siteOf(
      () =>
        `${STYLE}${PASSWORD}<button onclick="location.href = '${shop.base}/done'">Save</button>`
    );
    const folder = projectWith(dir, {
      a: recordingOf([
        PASSWORD_FIELD,
        click(2, "Save"),
        { ...click(5, "Print"), page: "https://shop.test/done" },
      ]),
    });
    try {
      const { stderr, stdout } = await runVisual(folder, ["a.har.json"], {
        BASE_URL: site.base,
        BASE_URL_2: shop.base,
        QADADDY_PASSWORD: "pw-of-the-first-site",
      });

      assert.match(stderr, /^qadaddy: 2 new pictures, /u, stdout);
      const seen = seenBy(shop);
      assert.ok(seen.length > 0, "the spy works");
      assert.deepEqual(
        seen.filter((text) => text.includes("pw-of-the-first-site")),
        []
      );
    } finally {
      await site.stop();
      await shop.stop();
    }
  }
);

// ---------- what becomes of a frame ----------

/** The exit codes of one run for each password, with a new page each time. */
const codesOf = async (
  pageOf: (url: string, password: string) => string,
  passwords: string[]
): Promise<{ codes: unknown[]; printed: string }> => {
  let shown = "";
  const site = await siteOf((url) => pageOf(url, shown));
  const folder = projectWith(dir, {
    a: recordingOf([PASSWORD_FIELD, click(2, "Save")]),
  });
  const codes: unknown[] = [];
  let printed = "";
  try {
    for (const password of passwords) {
      shown = password;
      const { code, stdout } = await runVisual(folder, ["a.har.json"], {
        BASE_URL: site.base,
        QADADDY_PASSWORD: password,
      });
      codes.push(code);
      printed += stdout;
    }
    return { codes, printed };
  } finally {
    await site.stop();
  }
};
const PASSWORDS = ["plain words", "iii", "WWWW.$&(+ more"];
const attribute = (text: string): string =>
  text.replaceAll("&", "&amp;").replaceAll('"', "&quot;");

test(
  "a frame that the page may not read is left out of the picture, with all that it shows: from another site, in a sandbox, and in a closed part of the page",
  { skip },
  async () => {
    let shown = "";
    const other = await siteOf(
      () => `${STYLE}<p>${shown}</p><p>${Math.random()}</p>`
    );
    try {
      for (const frame of [
        `<iframe src="${other.base}/"></iframe>`,
        `<iframe sandbox srcdoc="SHOWN"></iframe>`,
        `<iframe sandbox="allow-scripts" src="/own"></iframe>`,
        `<iframe srcdoc="${attribute(`<iframe src="${other.base}/"></iframe>`)}"></iframe>`,
        `<div id="closed"></div><script>document.querySelector("#closed").attachShadow({ mode: "closed" }).innerHTML = '<iframe src="${other.base}/"></iframe>';</script>`,
      ]) {
        const { codes, printed } = await codesOf((url, password) => {
          shown = password;
          const inner = `<p>${password}</p><p>${Math.random()}</p>`;
          return url === "/own"
            ? inner
            : `${STYLE}${PASSWORD}${frame.replace("SHOWN", attribute(inner))}${SAVE}`;
        }, PASSWORDS);

        assert.deepEqual(codes, [1, 0, 0], `${frame}\n${printed}`);
      }
    } finally {
      await other.stop();
    }
  }
);

const written = (text: string): string =>
  `<iframe id="own"></iframe><script>own.contentDocument.write(${JSON.stringify(text)}); own.contentDocument.close();</script>`;
const nested = (text: string): string =>
  `<iframe srcdoc="${attribute(`<iframe srcdoc="${attribute(text)}"></iframe>`)}"></iframe>`;

test(
  "a frame that belongs to the page is compared, and what is new in it is covered",
  { skip },
  async () => {
    for (const frameOf of [
      (text: string) => `<iframe srcdoc="${attribute(text)}"></iframe>`,
      () => `<iframe src="/own"></iframe>`,
      written,
      nested,
    ]) {
      let color = "green";
      const innerOf = (password: string): string =>
        `<p style="color: ${color}">Room ${randomUUID()} of ${password}</p>`;
      const pageOf = (url: string, password: string): string =>
        url === "/own"
          ? innerOf(password)
          : `${STYLE}${PASSWORD}${frameOf(innerOf(password))}${SAVE}`;
      let runs = 0;
      const { codes, printed } = await codesOf(
        (url, password) => {
          runs += url === "/own" ? 0 : 1;
          color = runs > 2 ? "red" : "green";
          return pageOf(url, password);
        },
        ["plain words", "iii", "iii"]
      );

      assert.deepEqual(codes, [1, 0, 1], `${frameOf("")}\n${printed}`);
    }
  }
);

test(
  "a frame that moves to another site while the picture is taken is left out too, and that site sees nothing",
  { skip },
  async () => {
    let shown = "";
    // Its picture never comes, so the frame is never done with loading.
    const other = await listen((call, response) => {
      if (call.method === "POST") {
        json(response, { ok: true });
      } else if (call.url === "/") {
        html(
          response,
          `${SPY}${STYLE}<p>${shown}</p><p>${Math.random()}</p><img src="/never">`
        );
      }
    });
    try {
      const { codes, printed } = await codesOf((url, password) => {
        shown = password;
        return url === "/own"
          ? `<p>Room ${randomUUID()}</p><script>new MutationObserver(() => { location.href = "${other.base}/"; }).observe(document, { characterData: true, subtree: true });</script>`
          : `${STYLE}${PASSWORD}<iframe src="/own"></iframe>${SAVE}`;
      }, PASSWORDS);

      assert.deepEqual(codes, [1, 0, 0], printed);
      assert.ok(other.received.length > 0, "the frame has moved");
      assert.deepEqual(
        seenBy(other).filter((text) => text.startsWith("changed: ")),
        []
      );
    } finally {
      await other.stop();
    }
  }
);

// ---------- what the page draws while the picture is taken ----------

test(
  "a text that the page draws while the picture is taken is covered too, also one that it never showed before, and it gets its own text back",
  { skip },
  async () => {
    const received: string[] = [];
    const { codes, printed } = await codesOf((url, password) => {
      received.push(decodeURIComponent(url));
      return `${STYLE}${PASSWORD}<p id="room">Room ${randomUUID()}</p><div id="late"></div><p id="later">-</p>${SAVE}
        <script>{
          const own = room.textContent, secret = ${JSON.stringify(password)};
          let isDrawn = false;
          new MutationObserver(() => {
            if (isDrawn) { if (room.textContent === own) fetch("/back?" + encodeURIComponent(late.textContent + ", " + later.textContent)); return; }
            isDrawn = true;
            room.textContent = own;
            late.innerHTML = "<p>Signed in with <b></b></p><input>";
            late.querySelector("b").textContent = late.querySelector("input").value = secret;
          }).observe(room, { characterData: true, childList: true, subtree: true });
          // Playwright lays its box over the password field right before it takes the picture.
          new MutationObserver((changes) => {
            if (changes.some(({ addedNodes }) => [...addedNodes].some(({ localName }) => localName === "x-pw-glass"))) later.textContent = "again " + secret;
          }).observe(document.documentElement, { childList: true });
        }</script>`;
    }, PASSWORDS);

    assert.deepEqual(codes, [1, 0, 0], printed);
    for (const password of PASSWORDS) {
      assert.ok(
        received.includes(
          `/back?Signed in with ${password}, again ${password}`
        ),
        received.join("\n")
      );
    }
  }
);

test(
  "what changes while the picture is taken without a new text in the page is covered too: the value of a field, its placeholder, a password that is shown, and a part that comes later",
  { skip },
  async () => {
    const received: string[] = [];
    const changes = [
      "first.value = secret",
      "area.value = secret",
      "first.placeholder = secret",
      "shown.type = 'text'",
      "part.attachShadow({ mode: 'open' }).innerHTML = '<i></i>', part.shadowRoot.firstChild.textContent = secret",
    ];
    for (const change of changes) {
      const { codes, printed } = await codesOf((url, password) => {
        received.push(url);
        return `${STYLE}${PASSWORD}<input id="first"><textarea id="area"></textarea><input id="shown" type="password"><p id="part"></p>${SAVE}
        <script>{
          const secret = ${JSON.stringify(password)};
          shown.value = secret;
          let isChanged = false;
          new MutationObserver((changes) => {
            if (isChanged || !changes.some(({ addedNodes }) => [...addedNodes].some(({ localName }) => localName === "x-pw-glass"))) return;
            isChanged = true;
            setTimeout(() => { ${change}; fetch("/changed"); }, 0);
          }).observe(document.documentElement, { childList: true });
        }</script>`;
      }, PASSWORDS);

      assert.deepEqual(codes, [1, 0, 0], `${change}\n${printed}`);
    }
    assert.equal(
      received.filter((url) => url === "/changed").length,
      changes.length * PASSWORDS.length,
      "each change came while the picture was taken"
    );
  }
);

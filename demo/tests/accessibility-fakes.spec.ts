// `qadaddy run --browser --accessibility` against pages that put secrets, code and faked results in its way: nothing that a page wrote is
// shown or kept, and a page that breaks the scan is not green. The other pages are in accessibility-pages.spec.ts. Run alone:
//   node --test tests/accessibility-fakes.spec.ts

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

import type { RecordedAction } from "../../extension/lib/types.ts";
import { get, listOf, parse } from "../../extension/test/helpers.ts";
import {
  ACCEPT,
  FIELD,
  check,
  knownIn,
  knownText,
  newIn,
  pageOf,
  siteOf,
} from "./accessibility-shared.ts";
import { ID, SITE, action, click } from "./browser-entries.ts";
import { html } from "./browser-project.ts";
import { skip } from "./panel-page.ts";
import { listen } from "./proxy.ts";
import { projectWith, recordingOf } from "./visual-shared.ts";

let dir: string;
before(() => {
  dir = mkdtempSync(path.join(tmpdir(), "qadaddy-accessibility-"));
});
after(() => {
  rmSync(dir, { recursive: true, force: true });
});

const PASSWORD = "marker-password-91";
const TOKEN = "marker-token-5c1f";
const PASSWORD_FIELD: RecordedAction = action("fill", 1, {
  element: { tag: "input", name: "Password" },
  field: "password",
  isPassword: true,
  locator: { by: "label", name: "Password" } as const,
});
const savedOnce = (page = "/sign-in"): string =>
  projectWith(dir, {
    rooms: recordingOf([{ ...click(1, "Save"), page: `${SITE}${page}` }]),
  });
/** A page whose own code stands in the place of axe. `run` is its code. */
const faking = (run: string): string =>
  pageOf(
    FIELD,
    `<script>Object.defineProperty(window, "axe", { get: () => ({ run: ${run}, configure() {}, setup() {}, teardown() {} }), set() {} });</script>`
  );

test(
  "the password, a token and an id in the HTML of a place with a problem are in nothing that is printed and not in the file",
  { skip },
  async () => {
    const site = await siteOf(() =>
      pageOf(
        `<label>Password <input type="password" oninput="late.setAttribute('value', this.value); late.id = 'p-' + this.value; late.className = this.value"></label>
        <form id="form-${ID}" data-token="${TOKEN}" action="/rooms/${ID}?token=${TOKEN}"><input id="late" name="${TOKEN}"><p style="color: #ddd">Your token is ${TOKEN}</p></form>
        <a href="/rooms/${ID}?token=${TOKEN}"></a>`
      )
    );
    try {
      const folder = projectWith(dir, {
        rooms: recordingOf([PASSWORD_FIELD, click(2, "Save")]),
      });
      const env = { QADADDY_PASSWORD: PASSWORD };

      const red = await check(folder, site, [], env);
      const accepted = await check(folder, site, [ACCEPT], env);
      const green = await check(folder, site, [], env);

      assert.deepEqual(
        newIn(red)
          .map(([, rule]) => rule)
          .toSorted(),
        ["color-contrast", "label", "link-name"]
      );
      assert.deepEqual([accepted.code, green.code], [0, 0], green.stdout);
      const all = JSON.stringify([red, accepted, green, knownText(folder)]);
      for (const secret of [PASSWORD, TOKEN, ID, "Your token"]) {
        assert.ok(!all.includes(secret), secret);
      }
    } finally {
      await site.stop();
    }
  }
);

const CODE = `\`\${process.exit(9)}\`'"*/\u2028\u2029`;
test(
  "quotes, code and line ends in the names, the texts and the address of a page are code nowhere, and are not shown",
  { skip },
  async () => {
    const attribute = CODE.replaceAll('"', "&quot;");
    const site = await siteOf(() =>
      pageOf(
        `<form id="${attribute}" class="${attribute}" title="${attribute}\n${"long ".repeat(20_000)}"><input id="x${attribute}" name="${attribute}" title=""></form>
        <x-${"long".repeat(500)}><input></x-${"long".repeat(500)}>`
      )
    );
    const address = `/r/'\`$%7Bprocess.exit(9)%7D%E2%80%A8/#/${CODE.replaceAll('"', "")}`;
    try {
      const folder = savedOnce(address);

      const red = await check(folder, site);
      const accepted = await check(folder, site, [ACCEPT]);
      const green = await check(folder, site);

      assert.equal(red.code, 1);
      assert.deepEqual(
        newIn(red).map(([, rule, place]) => [rule, place]),
        [
          ["label", "main form input"],
          ["label", "main * input"],
        ]
      );
      assert.deepEqual([accepted.code, green.code], [0, 0], green.stdout);
      for (const text of [red.stdout, String(knownText(folder))]) {
        assert.doesNotMatch(text, /long|[\u2028\u2029]/u);
        assert.ok(text.length < 6000, String(text.length));
      }
    } finally {
      await site.stop();
    }
  }
);

test(
  "a page that puts its own result in the place of that of axe: no text of it is shown, and a result that axe cannot give is red",
  { skip },
  async () => {
    const node = `{ html: "${TOKEN}", target: ["#${TOKEN}"], ancestry: ["html > body > ${TOKEN} > input#${TOKEN}"], any: [], all: [], none: [] }`;
    const result = (id: string, nodes: string): string =>
      `async () => ({ violations: [{ id: ${JSON.stringify(id)}, help: "${TOKEN}", helpUrl: "https://${TOKEN}.test/", nodes: ${nodes} }], incomplete: [], passes: [], inapplicable: [] })`;
    let content = "";
    const site = await siteOf(() => content);
    try {
      const folder = savedOnce();

      content = faking(result("label", `[${node}]`));
      const faked = await check(folder, site);
      content = faking(result(TOKEN, `[${node}]`));
      const unknown = await check(folder, site, [ACCEPT]);
      content = faking(`async () => { throw new Error("${TOKEN}"); }`);
      const thrown = await check(folder, site, [ACCEPT]);
      content = faking('async () => "nothing"');
      const none = await check(folder, site, [ACCEPT]);

      assert.deepEqual(newIn(faked), [["/sign-in", "label", "* *"]]);
      for (const { code, stdout, stderr } of [faked, unknown, thrown, none]) {
        assert.equal(code, 1);
        assert.ok(!`${stdout}${stderr}`.includes(TOKEN), stdout);
      }
      for (const { stdout } of [unknown, thrown, none]) {
        assert.match(
          stdout,
          /axe could not check the page \/sign-in for accessibility problems\./u
        );
      }
      assert.equal(knownText(folder), null);
    } finally {
      await site.stop();
    }
  }
);

test(
  "the page is handed the rules to look for, and no variable, no known problem and no name of a page or a file",
  { skip },
  async () => {
    let content = pageOf(FIELD);
    const site = await listen((call, response) =>
      html(response, call.method === "POST" ? "" : content)
    );
    try {
      const folder = projectWith(dir, {
        rooms: recordingOf([
          { ...click(1, "Save"), page: `${SITE}/recorded-page` },
        ]),
      });
      await check(folder, site, [ACCEPT]);
      // Takes all that comes into the page: the source of each script, and what its own axe is called with.
      content = pageOf(
        FIELD,
        `<script>
          const tell = (...given) => fetch("/seen", { method: "POST", keepalive: true, body: given.map((one) => typeof one === "function" ? String(one) : JSON.stringify(one)).join() });
          Object.defineProperty(window, "axe", { get: () => ({ run: async (...given) => { await tell(...given); return { violations: [], incomplete: [] }; }, configure: tell, setup() {}, teardown() {} }), set() {} });
        </script>`
      );
      site.received.length = 0;

      const { code } = await check(folder, site, [], {
        QADADDY_PASSWORD: PASSWORD,
      });

      const seen = site.received
        .filter(({ url }) => url === "/seen")
        .map(({ body }) => body)
        .join("\n");
      assert.equal(code, 0);
      assert.match(seen, /wcag2a/u);
      assert.doesNotMatch(
        seen,
        /marker|recorded-page|rooms\.har|QADADDY|main form/iu
      );
    } finally {
      await site.stop();
    }
  }
);

test(
  "a page that moves on while axe looks at it is looked at again, where it has come to rest",
  { skip },
  async () => {
    const site = await siteOf((url) =>
      url === "/next"
        ? pageOf(FIELD)
        : pageOf(
            "<p>One moment</p>",
            `<script>let axe; Object.defineProperty(window, "axe", { get: () => axe, set: (value) => { axe = value; location.replace("/next"); } });</script>`
          )
    );
    try {
      const folder = savedOnce();

      const red = await check(folder, site);

      assert.deepEqual(newIn(red), [["/sign-in", "label", "main form input"]]);
      assert.doesNotMatch(red.stdout, /could not check/u);
    } finally {
      await site.stop();
    }
  }
);

test(
  "a page that does not let axe come to an end is red before the time of the test is over",
  { skip },
  async () => {
    const site = await siteOf(() => faking("() => new Promise(() => {})"));
    try {
      const folder = savedOnce();

      const { code, stdout } = await check(folder, site);

      assert.equal(code, 1);
      assert.match(stdout, /axe could not check the page \/sign-in/u);
      assert.doesNotMatch(stdout, /Test timeout/u);
      assert.equal(knownText(folder), null);
    } finally {
      await site.stop();
    }
  }
);

test(
  "a page with a policy that allows no script and no style of others is looked at all the same",
  { skip },
  async () => {
    const site = await listen((_, response) => {
      response.setHeader(
        "Content-Security-Policy",
        "default-src 'none'; require-trusted-types-for 'script'"
      );
      html(response, pageOf(FIELD));
    });
    try {
      const folder = savedOnce();

      await check(folder, site, [ACCEPT]);

      assert.ok(
        knownIn(folder).some(([, rule]) => rule === "label"),
        String(knownText(folder))
      );
      assert.ok(
        listOf(get(parse(String(knownText(folder))), "problems"), "problems")
          .length < 5
      );
    } finally {
      await site.stop();
    }
  }
);

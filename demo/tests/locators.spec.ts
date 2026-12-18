// The locators that lib/recorder.ts chooses, checked with the real Playwright: each one, as the browser test writes it, has to
// find exactly one element, the one that was used. demo/tests/browser.spec.ts does the same on the demo site.
// Run alone:   node --test tests/locators.spec.ts

import assert from "node:assert/strict";
import { test, before, after } from "node:test";

import { chromium } from "playwright-core";
import type { Browser } from "playwright-core";

import type { Locator } from "../../extension/lib/types.ts";
import { itemAt, there } from "../../extension/test/helpers.ts";
import { recordOn } from "./clicks-page.ts";
import type { RecorderInPage } from "./clicks-page.ts";
import { executablePath, skip } from "./panel-page.ts";

const ID = "e2fe888e-b0ad-48c1-b6a4-d3d28369bea6";
const role = (kind: string, name: string): Locator => ({
  by: "role",
  role: kind,
  name,
});

let browser: Browser;
before(async () => {
  if (!skip) {
    browser = await chromium.launch({ executablePath });
  }
});
after(() => browser?.close());

type Recorded = Parameters<typeof recordOn>;
const record = (
  html: string,
  use: Recorded[2],
  check: Recorded[3]
): Promise<void> => recordOn(browser, html, use, check);

// What the case shows: [the page, the element that is clicked, its locator, the element that is meant when it is another one].
const CASES: Record<
  string,
  [html: string, target: string, expected: Locator, meant?: string]
> = {
  "a test id comes first": [
    '<button data-testid="save">Save</button>',
    "button",
    { by: "testid", name: "save" },
  ],
  "a test id with an id of a record in it is not used: another run has another one":
    [
      `<button data-testid="save-${ID}">Save</button>`,
      "button",
      role("button", "Save"),
    ],
  "a button by its text, also when an icon and a span are in it": [
    '<button><svg width="9" height="9"></svg> <span>Save\n all</span></button>',
    "button",
    role("button", "Save all"),
  ],
  "aria-label": [
    '<button aria-label="Close">x</button>',
    "button",
    role("button", "Close"),
  ],
  "aria-labelledby, with a label that is hidden": [
    '<b id="t" hidden>Delete it</b><button aria-labelledby="t">x</button>',
    "button",
    role("button", "Delete it"),
  ],
  "aria-labelledby with an id that is no selector": [
    '<b id=":r1:">Delete it</b><button aria-labelledby=":r1:">x</button>',
    "button",
    role("button", "Delete it"),
  ],
  "a style sheet in a label that is hidden": [
    '<b id="t" hidden><style>.a{}</style>Delete it</b><button aria-labelledby="t">x</button>',
    "button",
    role("button", "Delete it"),
  ],
  "text that is hidden from a screen reader is not in the name": [
    '<button><i aria-hidden="true">close</i> Close <u style="display:none">now</u></button>',
    "button",
    role("button", "Close"),
  ],
  "text from a style sheet is": [
    '<style>.x::before { content: "+" } .x::after { content: " \\201D"; display: block }</style><button class="x">Add</button>',
    "button",
    role("button", "+Add ”"),
  ],
  "blocks in a name are apart": [
    '<a href="#a"><div>One</div><div>Two</div></a>',
    "a",
    role("link", "One Two"),
  ],
  "an image in a link": [
    '<a href="#a"><img alt="Home" width="9" height="9"></a>',
    "a",
    role("link", "Home"),
  ],
  "the title of an svg": [
    '<button><svg width="9" height="9"><title>Print</title></svg></button>',
    "button",
    role("button", "Print"),
  ],
  "a title": [
    '<button title="Star"><svg width="9" height="9"></svg></button>',
    "button",
    role("button", "Star"),
  ],
  "an element with a role": [
    '<div role="tab" tabindex="0">Two</div>',
    "div",
    role("tab", "Two"),
  ],
  "a role that does not exist": [
    '<button role="knob">Turn</button>',
    "button",
    role("button", "Turn"),
  ],
  "a submit button without words": [
    '<form onsubmit="return false"><input type="submit"></form>',
    "input",
    role("button", "Submit"),
  ],
  "a button and a link of one name": [
    '<button>Save</button><a href="#a">Save</a>',
    "a",
    role("link", "Save"),
  ],
  "the same button, hidden": [
    "<button hidden>Save</button><button>Save</button>",
    "button >> nth=1",
    role("button", "Save"),
  ],
  "a field by its label": [
    "<label>Name <b>*</b> <input></label>",
    "input",
    role("textbox", "Name *"),
  ],
  "a field by its placeholder only": [
    '<input placeholder="City">',
    "input",
    role("textbox", "City"),
  ],
  "a password field has no role": [
    '<label for="p">Password</label><input id="p" type="password">',
    "input",
    { by: "label", name: "Password" },
  ],
  "two fields of one name, told apart by their placeholder": [
    '<label>Name <input placeholder="Room"></label><label>Name <input placeholder="Clock"></label>',
    "input >> nth=1",
    { by: "placeholder", name: "Clock" },
  ],
  "two fields of one name, told apart by their form": [
    '<form id="room"><label>Name <input name="name"></label></form><form id="clock"><label>Name <input name="name"></label></form>',
    "#clock input",
    { by: "css", name: '#clock input[name="name"]' },
  ],
  "a list whose label holds it": [
    "<label>Type <select><option>Clock</option><option>Video</option></select></label>",
    "select",
    role("combobox", "Type"),
  ],
  "the words of an element without a role": [
    '<div onclick="0">Card</div>',
    "div",
    { by: "text", name: "Card" },
  ],
  "a heading, a cell and a summary": [
    "<h2>Rooms</h2>",
    "h2",
    role("heading", "Rooms"),
  ],
  "a cell": [
    "<table><tr><td>Ann</td><td>Bob</td></tr></table>",
    "td >> nth=1",
    role("cell", "Bob"),
  ],
  "a summary": [
    "<details><summary>More</summary></details>",
    "summary",
    { by: "text", name: "More" },
  ],
  "words that are there twice, one of them hidden: Playwright counts both": [
    "<div hidden>Card</div><div>Card</div>",
    "div >> nth=1",
    { by: "text", name: "Card", nth: 1, of: 2 },
  ],
  "repeated rows": [
    "<ul><li>a <button>Add</button></li><li>b <button>Add</button></li></ul>",
    "button >> nth=1",
    { ...role("button", "Add"), nth: 1, of: 2 },
  ],
  "a button without any name, in a part of the page that has an id": [
    '<nav id="bar"><button><svg width="9" height="9"></svg></button></nav><button><svg width="9" height="9"></svg></button>',
    "#bar button",
    { by: "css", name: "#bar button" },
  ],
  "a button with the mark of another test tool": [
    '<button data-cy="go"><svg width="9" height="9"></svg></button><button></button>',
    "button >> nth=0",
    { by: "css", name: '[data-cy="go"]' },
  ],
  "a link without a name, by its address": [
    '<a href="#a"><svg width="9" height="9"></svg></a><a href="#b"><svg width="9" height="9"></svg></a>',
    "a >> nth=1",
    { by: "css", name: 'a[href="#b"]' },
  ],
  "a link whose address has a query: that can hold a token": [
    '<p><a href="#x?token=abc"><svg width="9" height="9"></svg></a></p>',
    "a",
    { by: "css", name: "a" },
  ],
  "nothing but the place": [
    '<p><i style="padding:9px"></i><i style="padding:9px"></i></p>',
    "i >> nth=1",
    { by: "css", name: "i:nth-of-type(2)" },
  ],
  "a checkbox that is drawn with CSS: its label is what Playwright can click": [
    '<label><input type="checkbox" style="position:absolute;opacity:0;width:0;height:0"><span>News</span></label>',
    "span",
    { by: "text", name: "News" },
    "span",
  ],
  "a checkbox under the drawing": [
    '<label style="position:relative"><input type="checkbox" style="width:40px;height:20px"><span style="position:absolute;inset:0 auto auto 0;width:60px;height:30px"></span> News</label>',
    "span",
    { by: "text", name: "News" },
    "label",
  ],
  "an ordinary checkbox": [
    '<label><input type="checkbox"> News</label>',
    "input",
    role("checkbox", "News"),
  ],
  "a very long name is not used": [
    `<div id="card" onclick="0">${"word ".repeat(60)}</div>`,
    "div",
    { by: "css", name: "#card" },
  ],
  "inside an open shadow root": [
    '<my-box></my-box><script>document.querySelector("my-box").attachShadow({ mode: "open" }).innerHTML = "<button>Inner</button>";</script>',
    "my-box button",
    role("button", "Inner"),
  ],
  "a style sheet and a script inside the words": [
    '<div onclick="0"><style>.a{}</style>Card<script>0</script></div>',
    "div",
    { by: "text", name: "Card" },
  ],
  "spaces that are not plain ones": [
    "<button>Save&nbsp;&nbsp; all​</button>",
    "button",
    role("button", "Save all"),
  ],
};

for (const [name, [html, target, expected, meant = target]] of Object.entries(
  CASES
)) {
  test(`${name}`, { skip }, async () => {
    await record(
      html,
      (page) =>
        target === "select"
          ? page.locator(target).press("v")
          : page.locator(target).click(),
      async (events, find, page) => {
        const { locator } = there(events.at(-1), "an event");
        assert.deepEqual(locator, expected);
        const found = find(locator);
        assert.equal(await found.count(), 1);
        assert.equal(
          await found.evaluate(
            (one, used) => one === used,
            await page.locator(meant).elementHandle()
          ),
          true
        );
      }
    );
  });
}

test(
  "a locator can be looked up as if there were no test ids, and that changes nothing on the page",
  { skip },
  async () => {
    const html =
      '<button data-testid="save" data-cy="go">Save</button><button data-testid="icon" data-cy="icon"></button><button></button>';
    await record(
      html,
      async (page) => {
        const htmlBefore = await page.content();
        const lookUp = (at: number, options?: { hasTestIds: boolean }) =>
          page.evaluate(
            ([index, more]) => {
              const recorder: RecorderInPage = Reflect.get(
                window,
                Symbol.for("QADaddy recorder")
              );
              const button = document.querySelectorAll("button")[index];
              if (button === undefined) {
                throw new TypeError(`No button ${index}`);
              }
              return recorder.lookUp(button, more).locator;
            },
            [at, options] as const
          );

        assert.deepEqual(await lookUp(0), { by: "testid", name: "save" });
        assert.deepEqual(
          await lookUp(0, { hasTestIds: false }),
          role("button", "Save")
        );
        assert.deepEqual(await lookUp(1, { hasTestIds: false }), {
          by: "css",
          name: "button:nth-of-type(2)",
        });
        assert.equal(await page.content(), htmlBefore);
      },
      (events) => assert.deepEqual(events, [])
    );
  }
);

test(
  "a hidden copy is no look-alike, and an element that is itself in a hidden part is still found",
  { skip },
  async () => {
    const id = "00000001-1111-4222-8333-444455556666";
    const list = `<ul><li>${id} <button>Open</button><a>More</a></li><li>x <button>Open</button><a>More</a></li></ul>`;
    for (const [mark, where, nth] of [
      ['aria-hidden="true"', "#real", 1],
      ["inert", "#real", 1],
      ['aria-hidden="true"', "#copy", 0],
    ] as const) {
      await record(
        `<div id="copy" ${where === "#copy" ? 'aria-hidden="true"' : mark}>${list}</div><div id="real">${list}</div>`,
        async (page) => {
          for (const target of ["li >> nth=0 >> button", "a >> nth=1"]) {
            await page.locator(`${where} ${target}`).click();
          }
        },
        async (events, find, page) => {
          const [open, more] = [itemAt(events, 0), itemAt(events, 1)];
          const real = page.locator(`${where} a`).nth(1);
          assert.equal(
            await find(more.locator).evaluate(
              (one, used) => one === used,
              await real.elementHandle()
            ),
            true,
            JSON.stringify(more.locator)
          );
          if (where === "#copy") {
            return;
          }
          assert.deepEqual(
            [more.locator?.nth, more.locator?.of, more.locator?.isShown],
            [nth, 2, true]
          );
          assert.deepEqual(open.ways?.[0]?.rows, [
            { kind: "li", in: "text", id, isShown: true },
          ]);
        }
      );
    }
  }
);

test(
  "a drawn checkbox can be ticked and unticked with the locator that is written",
  { skip },
  async () => {
    for (const name of Object.keys(CASES).filter(
      (title) =>
        title.includes("drawn with CSS") || title.includes("under the drawing")
    )) {
      const [html] = there(CASES[name], name);
      await record(
        html,
        (page) => page.locator("span").click(),
        async (events, find, page) => {
          const { locator, kind } = itemAt(events, 0);
          assert.equal(kind, "check");
          await find(locator).uncheck({ timeout: 2000 });
          assert.equal(await page.locator("input").isChecked(), false);
          await find(locator).check({ timeout: 2000 });
          assert.equal(await page.locator("input").isChecked(), true);
        }
      );
    }
  }
);

test(
  "what is in a field is in no locator: of the field, of its neighbours and of what stands around it",
  { skip },
  async () => {
    const typed = "typed-in-here";
    const html = `<label>Remind me in <input id="days" value=""> days <input type="checkbox" id="on"></label>
    <div role="button" tabindex="0" id="outer">Note <textarea id="note"></textarea></div><p contenteditable id="letter">Dear Ann</p>
    <div id="combo-box" role="button" tabindex="0">To <span role="combobox" contenteditable id="to">x</span></div>`;
    await record(
      html,
      async (page) => {
        for (const field of ["#days", "#note", "#letter", "#to"]) {
          await page.locator(field).click();
          await page.keyboard.type(typed);
        }
        await page.locator("#on").click();
        await page.locator("#outer").click({ position: { x: 3, y: 3 } });
        await page.locator("#letter").click();
        await page.locator("#combo-box").click({ position: { x: 3, y: 3 } });
      },
      async (events, find) => {
        const locators = events.map(({ locator }) => locator);
        assert.ok(events.filter(({ value }) => value === typed).length >= 2);
        assert.ok(locators.every((locator) => locator !== undefined));
        assert.doesNotMatch(JSON.stringify(locators), new RegExp(typed, "u"));
        for (const locator of locators) {
          assert.equal(await find(locator).count(), 1, JSON.stringify(locator));
        }
      }
    );
  }
);

test(
  "what React copies from a text area into the page is taken for typed text too",
  { skip },
  async () => {
    const html = `<label id="around">Note <textarea oninput="this.defaultValue = this.value"></textarea></label><div id="box" onclick="0">Box <textarea oninput="this.defaultValue = this.value"></textarea></div>`;
    await record(
      html,
      async (page) => {
        for (const field of [
          "#around textarea",
          "#box textarea",
          "#around textarea",
        ]) {
          await page.locator(field).click();
          await page.keyboard.type("typed-in-here");
        }
        await page.locator("#box").click({ position: { x: 3, y: 3 } });
      },
      async (events, find) => {
        assert.doesNotMatch(
          JSON.stringify(events.map(({ locator }) => locator)),
          /typed-in-here/u
        );
        for (const { locator } of events) {
          assert.equal(await find(locator).count(), 1, JSON.stringify(locator));
        }
      }
    );
  }
);

test(
  "the locator of a field is the one from before the typing",
  { skip },
  async () => {
    const html =
      "<input aria-label=\"Search\" oninput=\"this.setAttribute('aria-label', 'Search, 3 found')\"><button>Go</button>";
    await record(
      html,
      async (page) => {
        await page.locator("input").click();
        await page.keyboard.type("ab");
        await page.locator("button").click();
      },
      (events) => {
        assert.deepEqual(
          events.map(({ kind, locator }) => [kind, locator?.name]),
          [
            ["click", "Search"],
            ["fill", "Search"],
            ["click", "Go"],
          ]
        );
      }
    );
  }
);

test(
  "a page that breaks what the rules need loses the locator, not the click",
  { skip },
  async () => {
    await record(
      "<button>Save</button>",
      async (page) => {
        await page.evaluate(() => {
          window.getComputedStyle = () => {
            throw new Error("mine");
          };
        });
        await page.locator("button").click();
      },
      (events) => {
        assert.deepEqual(
          events.map(({ kind, element, locator }) => [
            kind,
            element?.name,
            locator,
          ]),
          [["click", "Save", undefined]]
        );
      }
    );
  }
);

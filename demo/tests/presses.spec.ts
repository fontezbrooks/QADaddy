// What counts as a click. Many component libraries act on the press of the button, so that no usable `click` follows: it
// comes on <html>, or not at all. The small pages here have the order of events of such lists and tabs. All input is real.
// Run alone:   node --test tests/presses.spec.ts

import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { chromium } from "playwright-core";
import type { Browser, BrowserContextOptions, Page } from "playwright-core";

import { addEvents } from "../../extension/lib/actions.ts";
import type { Locator } from "../../extension/lib/types.ts";
import { get, itemAt, there } from "../../extension/test/helpers.ts";
import { recordOn } from "./clicks-page.ts";
import { executablePath, skip, shownText } from "./panel-page.ts";

declare global {
  interface Window {
    /** When the button was pressed, as a small page here notes it. */
    pressed: number;
  }
}

// how long a person holds the button down
const HOLD_MS = 90;
const role = (kind: string, name: string): Locator => ({
  by: "role",
  role: kind,
  name,
});
type Point = [x: number, y: number];
type Use = (page: Page) => Promise<unknown>;
/** An action as [kind, locator]. */
type Done = [kind: string, locator: Locator | undefined];

let browser: Browser;
before(async () => {
  if (!skip) {
    browser = await chromium.launch({ executablePath });
  }
});
after(() => browser?.close());

const centre = async (page: Page, target: string): Promise<Point> => {
  const { x, y, width, height } = there(
    await page.locator(target).boundingBox(),
    `the place of ${target}`
  );
  return [x + width / 2, y + height / 2];
};

/** Presses and releases as a person does. */
const press = async (
  page: Page,
  target: string,
  { button = "left" }: { button?: "left" | "right" | "middle" } = {}
): Promise<void> => {
  await page.mouse.move(...(await centre(page, target)));
  await page.mouse.down({ button });
  await sleep(HOLD_MS);
  await page.mouse.up({ button });
  await sleep(20);
};

/** Presses on one place and releases on another. */
const drag = async (page: Page, from: Point, to: Point): Promise<void> => {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(...to, { steps: 5 });
  await page.mouse.up();
  await sleep(20);
};

/** The actions `use` gives on a page with `html`, without the opening, as [kind, locator]. `options` are those of the browser context. */
const actionsOf = async (
  html: string,
  use: Use,
  options: BrowserContextOptions = {}
): Promise<Done[]> => {
  const context = await browser.newContext(options);
  try {
    let result: Done[] | undefined;
    await recordOn(context, html, use, (events) => {
      result = events
        .filter(({ kind }) => kind !== "open")
        .map(({ kind, locator }): Done => [kind, locator]);
    });
    return there<Done[] | undefined>(result, "the actions");
  } finally {
    await context.close();
  }
};

// A list whose button opens it on pointerdown and then shuts the page off, and whose options choose on pointerup.
const LIST = `<button role="combobox" aria-label="Fruit"><span>Pick</span></button><p id="chosen"></p><script>
  const button = document.querySelector('button');
  button.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const list = document.body.appendChild(document.createElement('div'));
    list.setAttribute('role', 'listbox');
    list.style.pointerEvents = 'auto';
    list.innerHTML = ['Apple', 'Banana'].map((name) => '<div role="option"><span>' + name + '</span></div>').join('');
    document.body.style.pointerEvents = 'none';
    list.addEventListener('pointerup', ({ target }) => {
      document.querySelector('#chosen').textContent += target.closest('[role=option]').textContent + ' ';
      list.remove();
      document.body.style.pointerEvents = '';
    });
  });</script>`;

// A tab that switches on mousedown and draws its words anew.
const TABS = `<div role="tablist"><button role="tab" aria-selected="true"><span>One</span></button><button role="tab"><span>Two</span></button></div><p id="chosen"></p><script>
  for (const tab of document.querySelectorAll('[role=tab]')) tab.addEventListener('mousedown', () => {
    document.querySelector('#chosen').textContent += tab.textContent + ' ';
    tab.innerHTML = '<span>' + tab.textContent + '</span>';
  });</script>`;

// A list that a layer over the whole page covers on mousedown: the click comes on <body>.
const LAYER = `<div role="combobox" tabindex="0" aria-label="City"><span>Pick</span></div><script>
  document.querySelector('[role=combobox]').addEventListener('mousedown', ({ button }) => {
    if (button === 0) document.body.insertAdjacentHTML('beforeend', '<div><div id="layer" style="position:fixed;inset:0"></div></div>');
  });</script>`;

test(
  "a list that opens on the press and an option that is gone before the button is up are one action each, and can be repeated",
  { skip },
  async () => {
    await recordOn(
      browser,
      LIST,
      async (page) => {
        await press(page, "button");
        await press(page, "[role=option] >> nth=1");
      },
      async (events, find, page) => {
        assert.deepEqual(
          events.map(({ kind, element, locator }) => [kind, element, locator]),
          [
            [
              "click",
              { tag: "button", name: "Fruit" },
              role("combobox", "Fruit"),
            ],
            ["click", { tag: "div", name: "Banana" }, role("option", "Banana")],
          ]
        );
        for (const { locator } of events) {
          await find(locator).click({ timeout: 2000 });
        }
        assert.equal(await shownText(page.locator("#chosen")), "Banana Banana");
      }
    );
  }
);

test(
  "a tab that draws its words anew on the press is one action, and can be repeated",
  { skip },
  async () => {
    await recordOn(
      browser,
      TABS,
      (page) => press(page, "[role=tab] >> nth=1"),
      async (events, find, page) => {
        assert.deepEqual(
          events.map(({ kind, locator }) => [kind, locator]),
          [["click", role("tab", "Two")]]
        );
        await find(itemAt(events, 0).locator).click({ timeout: 2000 });
        assert.equal(await shownText(page.locator("#chosen")), "Two Two");
      }
    );
  }
);

test(
  "a label whose page handles the click itself, so that nothing happens to its checkbox, is one action",
  { skip },
  async () => {
    const html =
      '<label onclick="event.preventDefault(); this.title += 1"><input type="checkbox" style="opacity:0;width:0;height:0"><span>Agree</span></label>';
    await recordOn(
      browser,
      html,
      (page) => press(page, "span"),
      async (events, find, page) => {
        assert.deepEqual(
          events.map(({ kind, element, locator }) => [
            kind,
            element?.name,
            locator,
          ]),
          [["click", "Agree", { by: "text", name: "Agree" }]]
        );
        await find(itemAt(events, 0).locator).click({ timeout: 2000 });
        assert.equal(await page.locator("label").getAttribute("title"), "11");
      }
    );
    const radio = '<label><input type="radio" checked> Small</label>';
    assert.deepEqual(
      await actionsOf(radio, (page) => page.mouse.click(45, 20)),
      [],
      "it was chosen before"
    );
  }
);

// A field in which you type to search, and whose page puts the chosen name in: then the browser sends no `change`.
const SEARCH = `<input aria-label="City" oninput="document.querySelector('div').hidden = false"><div role="option" hidden style="width:80px">Oslo</div><button>Go</button><script>
  document.querySelector('div').addEventListener('mousedown', (event) => event.preventDefault()); // the focus stays in the field
  document.querySelector('div').addEventListener('click', () => { document.querySelector('input').value = 'Oslo'; });</script>`;

test(
  "what was typed into a field is kept when the page replaces it, once and before the choice",
  { skip },
  async () => {
    for (const isLeft of [true, false]) {
      await recordOn(
        browser,
        SEARCH,
        async (page) => {
          await page.locator("input").click();
          await page.keyboard.type("Os", { delay: 30 });
          await page.locator("div").click();
          if (isLeft) {
            await page.locator("button").click();
          }
        },
        (events) => {
          const actions = addEvents([], events);
          assert.deepEqual(
            actions.map(({ kind, value, element }) => [
              kind,
              value ?? get(element, "name"),
            ]),
            [
              ["fill", "Os"],
              ["click", "Oslo"],
              ...(isLeft ? [["click", "Go"]] : []),
            ]
          );
        }
      );
    }
  }
);

test(
  "a field whose page writes the text in another form while you type is one action with the final value",
  { skip },
  async () => {
    const html = `<input aria-label="Phone" oninput="this.value = this.value.replace(/\\D/g, '').replace(/^(...)(?=.)/, '$1-')"><button>Go</button>`;
    await recordOn(
      browser,
      html,
      async (page) => {
        await page.locator("input").click();
        await page.keyboard.type("5551", { delay: 80 });
        await page.keyboard.type("23", { delay: 80 });
        await page.locator("button").click();
      },
      (events) => {
        assert.deepEqual(
          addEvents([], events).map(({ kind, value }) => [kind, value]),
          [
            ["fill", "555-123"],
            ["click", undefined],
          ]
        );
      }
    );
  }
);

test("a password that the page replaces is not read", { skip }, async () => {
  await recordOn(
    browser,
    '<input type="password" aria-label="Password" oninput="setTimeout(() => { this.value = \'\'; })"><button>Go</button>',
    async (page) => {
      await page.locator("input").click();
      await page.keyboard.type("sesame");
      await page.locator("button").click();
    },
    (events) => assert.doesNotMatch(JSON.stringify(events), /"value"|sesame/u)
  );
});

test(
  "a list that is covered on the press, so that the click comes on the page, is one action",
  { skip },
  async () => {
    assert.deepEqual(
      await actionsOf(LAYER, (page) => press(page, "[role=combobox]")),
      [["click", role("combobox", "City")]]
    );
  }
);

test(
  "the time of an action is that of the press: a call that the press made starts after it",
  { skip },
  async () => {
    const html =
      '<button onmousedown="window.pressed = Date.now()">Save</button>';
    await recordOn(
      browser,
      html,
      (page) => press(page, "button"),
      async (events, _find, page) => {
        const pressed = await page.evaluate(() => window.pressed);
        const { at } = itemAt(events, 0);
        assert.ok(Date.parse(at) <= pressed, `${at} is after the press`);
        assert.ok(Date.parse(at) >= pressed - HOLD_MS);
      }
    );
  }
);

// What is one action today stays one: [the page, what is done, the actions].
const save: Done = ["click", role("button", "Save")];
const ONCE: Record<
  string,
  [html: string, use: Use, expected: Done[], options?: BrowserContextOptions]
> = {
  "an ordinary click": [
    "<button>Save</button>",
    (page) => press(page, "button"),
    [save],
  ],
  "a click without any pause": [
    "<button>Save</button>",
    (page) => page.locator("button").click(),
    [save],
  ],
  "each click of a double click, as before": [
    "<button>Save</button>",
    (page) => page.locator("button").dblclick(),
    [save, save],
  ],
  "the keyboard": [
    "<button>Save</button>",
    (page) => page.locator("button").press("Enter"),
    [save],
  ],
  "a press by mouse and then one with the keyboard": [
    "<button>Save</button>",
    async (page) => {
      await press(page, "button");
      await page.keyboard.press("Space");
    },
    [save, save],
  ],
  "a tap": [
    "<button>Save</button>",
    (page) => page.locator("button").tap(),
    [save],
    { hasTouch: true },
  ],
  "a label and its checkbox": [
    '<label><input type="checkbox"> News</label>',
    (page) => page.mouse.click(45, 20),
    [["check", role("checkbox", "News")]],
  ],
  "a label and its field": [
    "<label>Name <input></label>",
    (page) => page.mouse.click(20, 20),
    [["click", role("textbox", "Name")]],
  ],
  "a label and a button that is drawn as a checkbox": [
    '<label><button role="checkbox" style="width:20px;height:20px"></button> Agree</label>',
    (page) => page.mouse.click(50, 20),
    [["click", role("checkbox", "Agree")]],
  ],
  "a press in a wide button that moves a little": [
    '<button style="width:300px">Save</button>',
    (page) => drag(page, [40, 20], [90, 20]),
    [save],
  ],
  "a button that something covers on the press, so that the click comes on what is around it":
    [
      '<div style="position:relative" onclick="0"><button onmousedown="this.insertAdjacentHTML(\'afterend\', \'<i style=&quot;position:absolute;inset:0&quot;></i>\')">Save</button></div>',
      (page) => press(page, "button"),
      [save],
    ],
  "an element without a role": [
    '<div onclick="0">Card</div>',
    (page) => press(page, "div"),
    [["click", { by: "text", name: "Card" }]],
  ],
};

for (const [name, [html, use, expected, options]] of Object.entries(ONCE)) {
  test(`one action: ${name}`, { skip }, async () => {
    assert.deepEqual(await actionsOf(html, use, options), expected);
  });
}

// Nothing was chosen: [the page, what is done].
const LONG = `<p style="width:400px">${"Some words to select. ".repeat(12)}</p>`;
const NOTHING: Record<string, [html: string, use: Use]> = {
  "a press that moves away and is released beside the button": [
    "<button>Save</button><p>Text</p>",
    (page) => drag(page, [30, 20], [300, 200]),
  ],
  "a press on one button that is released on another": [
    '<div><button>Save</button> <button style="margin-left:100px">Stop</button></div>',
    async (page) =>
      drag(
        page,
        await centre(page, "button >> nth=0"),
        await centre(page, "button >> nth=1")
      ),
  ],
  "a press on a list that is moved away from it": [
    LIST,
    (page) => drag(page, [30, 20], [300, 300]),
  ],
  "selecting text": [LONG, (page) => drag(page, [30, 30], [300, 60])],
  "selecting text over two paragraphs": [
    `<div>${LONG}${LONG}</div>`,
    (page) => drag(page, [30, 30], [300, 200]),
  ],
  "dragging a link": [
    '<a href="#a" style="font-size:30px">Save</a>',
    (page) => drag(page, [30, 30], [300, 200]),
  ],
  "the right button": [
    "<button>Save</button>",
    (page) => press(page, "button", { button: "right" }),
  ],
  "the middle button": [
    "<button>Save</button>",
    (page) => press(page, "button", { button: "middle" }),
  ],
  "the right button on a list that opens on the press": [
    LAYER,
    (page) => press(page, "[role=combobox]", { button: "right" }),
  ],
  "a button that is switched off": [
    "<button disabled>Save</button>",
    (page) => press(page, "button"),
  ],
  "a press on nothing": ["<p>Text</p>", (page) => page.mouse.click(600, 500)],
  "events of the page itself": [
    TABS,
    (page) =>
      page.locator("[role=tab] >> nth=1").evaluate((tab) => {
        for (const type of [
          "pointerdown",
          "mousedown",
          "pointerup",
          "mouseup",
          "click",
        ]) {
          tab.dispatchEvent(
            new PointerEvent(type, {
              bubbles: true,
              composed: true,
              isPrimary: true,
              pointerType: "mouse",
            })
          );
        }
      }),
  ],
};

for (const [name, [html, use]] of Object.entries(NOTHING)) {
  test(`no action: ${name}`, { skip }, async () => {
    assert.deepEqual(await actionsOf(html, use), []);
  });
}

test("no action: scrolling by touch", { skip }, async () => {
  const html =
    '<meta name="viewport" content="width=device-width"><div style="height:3000px"><button style="width:300px;height:300px">Save</button></div>';
  const actions = await actionsOf(
    html,
    async (page) => {
      const devtools = await page.context().newCDPSession(page);
      const touch = (
        type: "touchStart" | "touchMove" | "touchEnd",
        y: number | null
      ) =>
        devtools.send("Input.dispatchTouchEvent", {
          type,
          touchPoints: y === null ? [] : [{ x: 100, y }],
        });
      await touch("touchStart", 250);
      for (const y of [230, 200, 150, 100, 60]) {
        await touch("touchMove", y);
      }
      await touch("touchEnd", null);
      await sleep(400);
      assert.ok(
        (await page.evaluate(() => window.scrollY)) > 50,
        "it did scroll"
      );
    },
    { hasTouch: true, isMobile: true, viewport: { width: 400, height: 600 } }
  );

  assert.deepEqual(actions, []);
});

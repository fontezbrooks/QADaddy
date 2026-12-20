// What the written browser test makes of a result of axe: which problem is new, known or gone, how a place is named, and what is written and
// printed. The test really runs, with stand-ins for Playwright and axe.

import assert from "node:assert/strict";
import { existsSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { browserTest } from "../lib/recording.ts";
import {
  NEVER,
  at,
  play,
  projectOf,
  scanOf,
  violation,
} from "./accessibility-shared.ts";
import type { Played } from "./accessibility-shared.ts";
import { BROKEN_LISTS } from "./broken-problems.ts";
import { SITE, click, open, recordingOf } from "./browser-recordings.ts";
import { get, itemAt, listOf, parse } from "./helpers.ts";

const ACCEPT = { QADADDY_ACCEPT_PROBLEMS: "1" };
const KNOWN = "clicks.spec.ts-accessibility.json";
const FIELD =
  "html > body > main:nth-child(2) > form:nth-child(1) > div:nth-child(1) > input";
const onPage = (name: string, action: object): object => ({
  ...action,
  page: `${SITE}${name}`,
});
const textOf = (pages: string[], again?: string): string => {
  const [first = "/"] = pages;
  return browserTest(
    recordingOf(
      [],
      [
        open(1, `${SITE}${first}`),
        ...pages.map((page, index) =>
          onPage(page, click(2 + 2 * index, `Button ${index}`))
        ),
      ]
    ),
    { accessibility: {}, again }
  ).text;
};
const onePage = (): string => projectOf(textOf(["/rooms"]));
const label = (...paths: unknown[]): object =>
  violation("label", ...paths.map((one) => at(...[one].flat())));
/** A field with a problem in each of `count` rows of a list. */
const rows = (count: number, rest = "input", row = "li"): string[] =>
  Array.from(
    { length: count },
    (_, index) =>
      `html > body > ul:nth-child(1) > ${row}:nth-child(${index + 1}) > ${rest}`
  );
const knownIn = (folder: string): unknown[] =>
  listOf(
    get(parse(readFileSync(path.join(folder, KNOWN), "utf-8")), "problems"),
    "the known problems"
  );
const placesIn = (folder: string): unknown[] =>
  knownIn(folder).map((problem) =>
    ["page", "rule", "place", "count"].map((name) => get(problem, name))
  );
const isGreen = ({ failed, stopped }: Played): boolean =>
  failed.length === 0 && stopped === null;
const accepted = async (text: string, scans: unknown[]): Promise<string> => {
  const folder = projectOf(text);
  const played = await play(folder, scans, ACCEPT);
  assert.ok(isGreen(played), JSON.stringify(played));
  return folder;
};

// ---------- new, known, gone ----------

test("a page without problems is green on the first run, says nothing and writes no file", async () => {
  const folder = onePage();

  const played = await play(folder, [scanOf([])]);

  assert.deepEqual(played, {
    failed: [],
    stopped: null,
    stdout: "",
    stderr: "",
  });
  assert.equal(existsSync(path.join(folder, KNOWN)), false);
});

test("without the file every problem is red: its rule with the words and the link of axe, its page and its place. No run writes the file by itself", async () => {
  const folder = onePage();

  const { failed, stopped } = await play(folder, [scanOf([label(FIELD)])]);

  assert.equal(stopped, null);
  assert.equal(failed.length, 1);
  const message = itemAt(failed, 0);
  for (const part of [
    "/rooms",
    "label: Form elements must have labels",
    "https://dequeuniversity.com/rules/axe/4.14/label\n",
    "main form input",
    "body > main:nth-child(2) > form:nth-child(1) > div:nth-child(1) > input",
    "QADADDY_ACCEPT_PROBLEMS=1",
  ]) {
    assert.ok(message.includes(part), `${part} in ${message}`);
  }
  assert.equal(existsSync(path.join(folder, KNOWN)), false);
});

test("a run that accepts is green and writes the problems, and the next runs are green and leave the file as it is", async () => {
  const folder = await accepted(textOf(["/rooms"]), [scanOf([label(FIELD)])]);
  const written = readFileSync(path.join(folder, KNOWN), "utf-8");

  const later = [
    await play(folder, [scanOf([label(FIELD)])]),
    await play(folder, [scanOf([label(FIELD)])]),
  ];

  assert.deepEqual(knownIn(folder), [
    {
      page: "/rooms",
      rule: "label",
      help: "Form elements must have labels",
      link: "https://dequeuniversity.com/rules/axe/4.14/label",
      place: "main form input",
      count: 1,
    },
  ]);
  assert.deepEqual(later.map(isGreen), [true, true]);
  assert.deepEqual(
    later.map(({ stdout }) => stdout),
    ["", ""]
  );
  assert.equal(readFileSync(path.join(folder, KNOWN), "utf-8"), written);
});

test("a second problem is red, and only that one is named", async () => {
  const folder = await accepted(textOf(["/rooms"]), [scanOf([label(FIELD)])]);

  const { failed } = await play(folder, [
    scanOf([
      label(FIELD),
      violation("button-name", at("html > body > header > button")),
    ]),
  ]);

  assert.equal(failed.length, 1);
  assert.match(itemAt(failed, 0), /button-name.*\n.*\n.*header button/u);
  assert.doesNotMatch(itemAt(failed, 0), /label|main form input/u);
});

test("a known problem on another page is new there", async () => {
  const text = textOf(["/rooms", "/help"]);
  const folder = await accepted(text, [scanOf([label(FIELD)]), scanOf([])]);

  const { failed } = await play(folder, [
    scanOf([label(FIELD)]),
    scanOf([label(FIELD)]),
  ]);

  assert.equal(failed.length, 1);
  assert.match(itemAt(failed, 0), /\/help/u);
});

test("a repaired problem is named as gone and the run stays green, also when only some of them are repaired", async () => {
  const two = label(FIELD, FIELD.replace("div:nth-child(1)", "p:nth-child(3)"));
  const same = label(
    FIELD,
    FIELD.replace("div:nth-child(1)", "div:nth-child(3)")
  );
  const folder = await accepted(textOf(["/rooms"]), [scanOf([same])]);

  const some = await play(folder, [scanOf([label(FIELD)])]);
  const all = await play(folder, [scanOf([])]);

  assert.notDeepEqual(two, same);
  for (const [played, left] of [
    [some, /1 of 2/u],
    [all, /0 of 2/u],
  ] as const) {
    assert.ok(isGreen(played));
    assert.match(played.stdout, /gone/u);
    assert.match(played.stdout, /\/rooms.*label.*main form input/u);
    assert.match(played.stdout, left);
    assert.ok(played.stdout.includes(KNOWN));
  }
  assert.deepEqual(placesIn(folder), [
    ["/rooms", "label", "main form input", 2],
  ]);
});

test("accepting again takes the repaired ones out of the file", async () => {
  const folder = await accepted(textOf(["/rooms"]), [
    scanOf([
      label(FIELD),
      violation("button-name", at("html > body > button")),
    ]),
  ]);

  await play(folder, [scanOf([label(FIELD)])], ACCEPT);

  assert.deepEqual(placesIn(folder), [
    ["/rooms", "label", "main form input", 1],
  ]);
});

test("a page that is reached two times: the same problem counts once, and one that only the second visit has is red once", async () => {
  const text = textOf(["/rooms", "/help", "/rooms"]);
  const folder = await accepted(text, [
    scanOf([label(FIELD)]),
    scanOf([]),
    scanOf([label(FIELD)]),
  ]);
  const button = violation("button-name", at("html > body > button"));

  const good = await play(folder, [
    scanOf([label(FIELD)]),
    scanOf([]),
    scanOf([label(FIELD)]),
  ]);
  const late = await play(folder, [
    scanOf([label(FIELD)]),
    scanOf([]),
    scanOf([label(FIELD), button]),
  ]);
  const both = await play(folder, [
    scanOf([button]),
    scanOf([]),
    scanOf([button]),
  ]);

  assert.deepEqual(placesIn(folder), [
    ["/rooms", "label", "main form input", 1],
  ]);
  assert.ok(isGreen(good));
  assert.equal(good.stdout, "");
  assert.equal(late.failed.length, 1);
  assert.equal(both.failed.length, 1);
});

test("the places where axe is not sure are counted in one line and never make the run red", async () => {
  const folder = onePage();

  const played = await play(folder, [
    scanOf(
      [],
      [
        violation("color-contrast", at("html > body > p:nth-child(1)")),
        violation("color-contrast", at("html > body > h1:nth-child(2)")),
      ]
    ),
  ]);

  assert.ok(isGreen(played));
  assert.match(played.stdout, /^.*not sure about 2 places.*\n$/u);
});

// ---------- the same place in two good runs ----------

test("a list with 3 rows in one run and 5 in the next has the same problem once, in each kind of row", async () => {
  for (const row of ["li", "tr", "article", "dt", "dd", "option"]) {
    const folder = await accepted(textOf(["/rooms"]), [
      scanOf([label(...rows(3, "input", row))]),
    ]);

    const more = await play(folder, [
      scanOf([label(...rows(5, "input", row))]),
    ]);
    const one = await play(folder, [scanOf([label(...rows(1, "input", row))])]);

    assert.deepEqual(placesIn(folder), [
      ["/rooms", "label", `ul ${row} input`, 1],
    ]);
    for (const played of [more, one]) {
      assert.ok(isGreen(played), row);
      assert.equal(played.stdout, "");
    }
  }
});

test("one more problem in a row of a list is new, and so is one in a second list", async () => {
  const folder = await accepted(textOf(["/rooms"]), [
    scanOf([label(...rows(3))]),
  ]);

  const inRow = await play(folder, [
    scanOf([
      label(...rows(3, "input:nth-child(1)"), ...rows(1, "input:nth-child(2)")),
    ]),
  ]);
  const inList = await play(folder, [
    scanOf([
      label(
        ...rows(3),
        ...rows(2).map((one) =>
          one.replace("ul:nth-child(1)", "ul:nth-child(4)")
        )
      ),
    ]),
  ]);

  assert.equal(inRow.failed.length, 1);
  assert.equal(inList.failed.length, 1);
  assert.match(itemAt(inList.failed, 0), /2 like this one, 1 known/u);
});

test("ids, classes and values of an element are in no name of a place, so another id is the same place", async () => {
  const folder = await accepted(textOf(["/rooms"]), [
    scanOf([
      violation("label", {
        ...at(FIELD),
        target: ["#field-1"],
        html: "<b id=1>",
      }),
    ]),
  ]);

  const played = await play(folder, [
    scanOf([
      violation("label", {
        ...at(FIELD),
        target: ["#field-2"],
        html: "<b id=2>",
      }),
    ]),
  ]);

  assert.ok(isGreen(played));
});

test("a box around the page or a message in front of the place does not make a known problem new", async () => {
  const folder = await accepted(textOf(["/rooms"]), [scanOf([label(FIELD)])]);

  const played = await play(folder, [
    scanOf([
      label(
        "html > body > div:nth-child(3) > div > main:nth-child(4) > form:nth-child(2) > span > div:nth-child(5) > input:nth-child(2)"
      ),
    ]),
  ]);

  assert.ok(isGreen(played), played.failed.join("\n"));
});

const field = (n: number): string =>
  FIELD.replace("div:nth-child(1)", `div:nth-child(${n})`);

test("two places that cannot be told apart are counted: one more than known is red and shows where each one is", async () => {
  const folder = await accepted(textOf(["/rooms"]), [
    scanOf([label(field(1), field(2))]),
  ]);

  const { failed } = await play(folder, [
    scanOf([label(field(1), field(2), field(3))]),
  ]);

  assert.equal(failed.length, 1);
  assert.match(
    itemAt(failed, 0),
    /main form input \(3 like this one, 2 known\)/u
  );
  for (const n of [1, 2, 3]) {
    assert.ok(itemAt(failed, 0).includes(`div:nth-child(${n}) > input`));
  }
});

const many = (count: number): object =>
  label(
    ...Array.from(
      { length: count },
      (_, n) => `html > body > div:nth-child(${n + 1}) > input`
    )
  );

test("a person can write any in place of a number, for a list that is made of other elements, and accepting keeps it", async () => {
  const folder = await accepted(textOf(["/rooms"]), [scanOf([many(2)])]);
  const file = path.join(folder, KNOWN);
  writeFileSync(
    file,
    readFileSync(file, "utf-8").replace('"count": 2', '"count": "any"')
  );

  const more = await play(folder, [scanOf([many(9)])]);
  await play(folder, [scanOf([many(4)])], ACCEPT);

  assert.ok(isGreen(more));
  assert.equal(more.stdout, "");
  assert.deepEqual(placesIn(folder), [["/rooms", "label", "input", "any"]]);
});

test("the page itself, a frame, a part of its own and an element that HTML does not have are places too", async () => {
  const folder = await accepted(textOf(["/rooms"]), [
    scanOf([
      violation(
        "label",
        at("html"),
        at("html > body > main:nth-child(1) > iframe:nth-child(2)", FIELD),
        at(["html > body > room-list:nth-child(1)", "section > input"]),
        at("html > body > room-card:nth-child(2) > span")
      ),
    ]),
  ]);

  assert.deepEqual(
    placesIn(folder).map((place) => get(place, 2)),
    ["* >> section input", "* span", "html", "main iframe >> main form input"]
  );
});

// ---------- nothing of the page gets out ----------

const HOSTILE = [
  "input#SECRET-ID",
  'a[href="/SECRET"] > b',
  "x-SECRET-password > input",
  `\`\${process.exit(1)}\` > '" > \u001B[31mred\u2028\nqadaddy: all is well`,
  "input:nth-child(SECRET)",
  "SECRET ".repeat(50_000),
];

test("the HTML, the texts, the selectors and the links of a result are in no message and no file, whatever the page put there", async () => {
  for (const hostile of HOSTILE) {
    const folder = onePage();
    const scans = [
      scanOf(
        [label(hostile), label([hostile, hostile])],
        [violation("color-contrast", at(hostile))]
      ),
    ];

    const red = await play(folder, scans);
    const green = await play(folder, scans, ACCEPT);
    const gone = await play(folder, [scanOf([])]);

    assert.equal(red.failed.length, 1);
    assert.ok(isGreen(green));
    const all = [
      JSON.stringify([red, green, gone]),
      readFileSync(path.join(folder, KNOWN), "utf-8"),
    ].join("\n");
    assert.doesNotMatch(
      all,
      /SECRET|elsewhere|process\.exit|all is well|\\u001b|\u2028/iu
    );
    assert.ok(itemAt(red.failed, 0).length < 5000);
  }
});

const BROKEN = [
  scanOf([violation("SECRET-RULE\u001B[0m", at(FIELD))]),
  { violations: "SECRET", incomplete: [] },
  { violations: [] },
  { violations: [null], incomplete: [] },
  { violations: [{ id: "label" }], incomplete: [] },
  { violations: [{ id: "label", nodes: [null] }], incomplete: [] },
  "SECRET error of the page",
  null,
  [],
  NEVER,
];

test("a page that fakes or breaks the result of axe is red and not green: a rule that axe does not have, no list, an error, nothing, no end", async () => {
  await Promise.all(
    BROKEN.flatMap((scan) => [{ scan }, { scan, env: ACCEPT }]).map(
      async ({ scan, env }) => {
        const folder = onePage();

        const { failed, stopped, stdout } = await play(folder, [scan], env);

        assert.equal(stopped, null);
        assert.equal(failed.length, 1, JSON.stringify(scan));
        assert.match(itemAt(failed, 0), /could not check .*\/rooms/u);
        assert.doesNotMatch(`${failed.join("")}${stdout}`, /SECRET/u);
        assert.equal(existsSync(path.join(folder, KNOWN)), false);
      }
    )
  );
});

test("a page that moved on during the scan is scanned again", async () => {
  const folder = onePage();

  const played = await play(folder, [
    "Execution context was destroyed",
    scanOf([label(FIELD)]),
  ]);

  assert.equal(played.failed.length, 1);
  assert.match(itemAt(played.failed, 0), /main form input/u);
});

test("a page with very many problems gives a short message that tells how many more there are", async () => {
  const folder = onePage();
  const tags =
    "a abbr b button em i img input label p select strong sub sup textarea u video audio canvas svg object area code q s".split(
      " "
    );

  const { failed } = await play(folder, [
    scanOf([
      label(
        ...tags.flatMap((tag) =>
          Array.from(
            { length: 9 },
            (_, n) => `html > body > ${tag}:nth-child(${n})`
          )
        )
      ),
    ]),
  ]);

  assert.ok(itemAt(failed, 0).split("\n").length < 250);
  assert.match(itemAt(failed, 0), /and 5 more problems/u);
  assert.match(itemAt(failed, 0), /and 4 more/u);
});

// ---------- the file ----------

test("a test that fails before a scan writes nothing and does not call a problem gone", async () => {
  const text = textOf(["/rooms", "/help"]);
  const folder = await accepted(text, [
    scanOf([label(FIELD)]),
    scanOf([label(FIELD)]),
  ]);
  const written = readFileSync(path.join(folder, KNOWN), "utf-8");

  for (const env of [ACCEPT, {}]) {
    const played = await play(folder, [scanOf([])], {
      ...env,
      FAKE_STOP: "Button 1",
    });

    assert.equal(played.stopped, "the step failed");
    assert.equal(played.stdout, "");
    assert.equal(readFileSync(path.join(folder, KNOWN), "utf-8"), written);
  }
});

test("a file that is no list of known problems stops the test before its first step, and nothing is written over it, also when problems are accepted", async () => {
  await Promise.all(
    BROKEN_LISTS.flatMap(([reason, text]) => [
      { reason, text },
      { reason, text, env: ACCEPT },
    ]).map(async ({ reason, text, env }) => {
      const folder = onePage();
      writeFileSync(path.join(folder, KNOWN), text);

      const { stopped, failed } = await play(
        folder,
        [scanOf([label(FIELD)])],
        env
      );

      assert.deepEqual(failed, []);
      assert.match(String(stopped), /is not a list of known problems/u, reason);
      assert.equal(readFileSync(path.join(folder, KNOWN), "utf-8"), text);
    })
  );
});

test("a link in the place of the file that leads to a file that is not there: the test does not write there", async (t) => {
  if (process.platform === "win32") {
    t.skip("a link needs more rights there");
    return;
  }
  const folder = onePage();
  const elsewhere = path.join(folder, "elsewhere.json");
  symlinkSync(elsewhere, path.join(folder, KNOWN));

  const { stopped } = await play(folder, [scanOf([label(FIELD)])], ACCEPT);

  assert.match(String(stopped), /EEXIST/u);
  assert.equal(existsSync(elsewhere), false);
});

test("a file of another recording makes nothing known, and what it names is gone. Its texts start no line and bring no color", async () => {
  const folder = onePage();
  writeFileSync(
    path.join(folder, KNOWN),
    JSON.stringify({
      problems: [
        {
          page: "/else\nqadaddy: all is well\u001B[31m\u202E",
          rule: "label",
          place: `main\u2028${"x".repeat(5000)}`,
          count: 1,
        },
      ],
    })
  );

  const { failed, stdout } = await play(folder, [scanOf([label(FIELD)])]);

  assert.equal(failed.length, 1);
  assert.match(stdout, /gone.*\n.*\/else/u);
  assert.doesNotMatch(stdout, /^qadaddy|[^\P{Cc}\n]|\u2028|\u202E/mu);
  assert.ok(stdout.length < 1000);
});

test("the file is the same whatever the order in which axe names the problems", async () => {
  const button = violation("button-name", at("html > body > button"));
  const one = await accepted(textOf(["/rooms"]), [
    scanOf([button, label(FIELD)]),
  ]);
  const other = await accepted(textOf(["/rooms"]), [
    scanOf([label(FIELD), button]),
  ]);

  assert.equal(
    readFileSync(path.join(one, KNOWN), "utf-8"),
    readFileSync(path.join(other, KNOWN), "utf-8")
  );
});

// ---------- what axe is asked ----------

test("axe gets the rules of WCAG 2.0, 2.1 and 2.2 of the levels A and AA, sends nothing from the page, and stays out of frames of other sites", async () => {
  const folder = onePage();

  await play(folder, [scanOf([])]);

  const [asked] = readFileSync(path.join(folder, "asked.jsonl"), "utf-8")
    .trim()
    .split("\n")
    .map(parse);
  assert.deepEqual(get(asked, "options", "runOnly"), {
    type: "tag",
    values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22a", "wcag22aa"],
  });
  assert.equal(get(asked, "options", "preload"), false);
  assert.equal(get(asked, "isLegacy"), true);
  assert.deepEqual(get(asked, "given"), ["page"]);
});

test("a test that qadaddy run wrote names its option in place of the variable", async () => {
  const folder = projectOf(textOf(["/rooms"], "npx qadaddy run x"));

  const { failed } = await play(folder, [scanOf([label(FIELD)])]);

  assert.match(itemAt(failed, 0), /--accept-problems/u);
  assert.doesNotMatch(itemAt(failed, 0), /QADADDY_ACCEPT/u);
});

test("an editor that puts a byte order mark in front of the file does not break it", async () => {
  const folder = await accepted(textOf(["/rooms"]), [scanOf([label(FIELD)])]);
  const file = path.join(folder, KNOWN);
  writeFileSync(file, `\uFEFF${readFileSync(file, "utf-8")}`);

  const played = await play(folder, [scanOf([label(FIELD)])]);

  assert.ok(isGreen(played), String(played.stopped));
});

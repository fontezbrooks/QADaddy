// What the command line tool says when it is called in a wrong way, and its help.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { fromHar } from "../../extension/lib/recording.ts";
import { get, listOf, parse, recordOf } from "../../extension/test/helpers.ts";
import { FIXTURES, makeProject, cli, write, saved, clicked } from "./tool.ts";

const USAGE =
  /^Usage: qadaddy generate <file> \[--format playwright\|typescript\|bash\|k6\|browser\|refusals\|mocks\|postman\] \[--visual\] \[--accessibility\], or qadaddy generate <file\.\.\.> --format openapi, or qadaddy run \[--browser \[--visual\] \[--accessibility \[--accept-problems\]\]\|--refusals\|--twice\] <file\.\.\.> \[-- <Playwright options>\], or qadaddy ci <file\.\.\.>, or qadaddy sign-in <file>\n$/u;
/** A recording of step 1, when the clicks had no locators yet. */
const withoutLocators = (): string => {
  const log = recordOf(get(parse(clicked()), "log"), "the log");
  const field = recordOf(log._QADaddy, "the field of QADaddy");
  return JSON.stringify({
    log: {
      ...log,
      _QADaddy: {
        ...field,
        actions: listOf(field.actions, "the actions").map((action) => {
          const { locator, ...rest } = recordOf(action, "an action");
          return rest;
        }),
      },
    },
  });
};

// ---------- a certificate that Node does not trust ----------

test("the help says what each command sends, and that refusal tests belong on a test system", async () => {
  for (const word of ["--help", "-h", "help"]) {
    const { code, stdout, stderr } = await cli([word]);

    assert.deepEqual([code, stderr], [0, ""]);
    assert.match(`${stdout.split("\n")[0]}\n`, USAGE);
    assert.match(
      stdout,
      /--twice .*two times.*test system only.*--refusals .*must refuse.*QADADDY_EMAIL_2 and QADADDY_PASSWORD_2.*test system only, with accounts made for testing.*\n {2}ci .*GitHub Actions.*sends nothing.*never writes over a file.*test system only/su
    );
  }
});

// ---------- wrong calls ----------

const NO_STEPS = JSON.stringify({ log: { entries: [] } });

// [what is wrong, the arguments, what the tool says]. The files are made below.
type Wrong = [reason: string, args: string[], message: RegExp];
const WRONG: Wrong[] = [
  ["no command", [], USAGE],
  ["an unknown command", ["play", "a.har.json"], USAGE],
  ["generate without a file", ["generate"], USAGE],
  ["generate with two files", ["generate", "a.har.json", "b.har.json"], USAGE],
  [
    "generate --format openapi without a file",
    ["generate", "--format", "openapi"],
    USAGE,
  ],
  [
    "generate --format mocks with two files",
    ["generate", "--format", "mocks", "a.har.json", "b.har.json"],
    USAGE,
  ],
  ["run without a file", ["run"], USAGE],
  ["ci without a file", ["ci"], USAGE],
  [
    "ci with an option to write over a file, which there is not",
    ["ci", "--force", "a.har.json"],
    /^qadaddy: .*--force.*\n$/u,
  ],
  ["run with Playwright options only", ["run", "--", "--headed"], USAGE],
  [
    "an unknown format",
    ["generate", "a.har.json", "--format", "python"],
    /^qadaddy: Unknown format "python"\. Use playwright, typescript, bash, k6, browser, refusals, mocks, openapi or postman\.\n$/u,
  ],
  [
    "a format without a value",
    ["generate", "a.har.json", "--format"],
    /^qadaddy: .*--format.*\n$/u,
  ],
  [
    "a name every object has",
    ["generate", "a.har.json", "--format", "constructor"],
    /^qadaddy: Unknown format "constructor"/u,
  ],
  [
    "an unknown option",
    ["generate", "a.har.json", "--fast"],
    /^qadaddy: .*--fast.*\n$/u,
  ],
  [
    'a Playwright option without "--"',
    ["run", "a.har.json", "--headed"],
    /^qadaddy: .*--headed.*\n$/u,
  ],
  [
    'an option for Playwright before "--", with --browser',
    ["run", "--browser", "clicks.har.json", "--headed"],
    /^qadaddy: .*--headed.*\n$/u,
  ],
  ...[
    ["generate", "--format", "browser"],
    ["run", "--browser"],
  ].flatMap((command): Wrong[] => [
    [
      `${command.join(" ")}: a file without clicks`,
      [...command, "a.har.json"],
      /^qadaddy: a\.har\.json: No browser test: no clicks were recorded\. Tick "Record clicks" and record again\.\n$/u,
    ],
    [
      `${command.join(" ")}: clicks from before there were locators`,
      [...command, "old.har.json"],
      /^qadaddy: old\.har\.json: No browser test: 2 of the 2 recorded actions have no locator, .* Record it again\.\n$/u,
    ],
    [
      `${command.join(" ")}: a file that is not a HAR`,
      [...command, "not.har.json"],
      /^qadaddy: not\.har\.json: This is not a HAR file\.\n$/u,
    ],
  ]),
  ...[
    ["generate", "--format", "refusals"],
    ["run", "--refusals"],
  ].flatMap((command): Wrong[] => [
    [
      `${command.join(" ")}: a file in which nobody is signed in`,
      [...command, "open.har.json"],
      /^qadaddy: open\.har\.json: No refusal test: no call was sent with a session, a token or a key after a sign-in\.\n$/u,
    ],
    [
      `${command.join(" ")}: a file with no requests`,
      [...command, "none.har.json"],
      /^qadaddy: none\.har\.json: No requests to replay: [^\n]*\n$/u,
    ],
    [
      `${command.join(" ")}: a file that is not a HAR`,
      [...command, "not.har.json"],
      /^qadaddy: not\.har\.json: This is not a HAR file\.\n$/u,
    ],
  ]),
  [
    "generate --format mocks: a file with no calls",
    ["generate", "--format", "mocks", "none.har.json"],
    /^qadaddy: none\.har\.json: No mocks: there is no call with an answer that Playwright can give\.\n$/u,
  ],
  [
    "generate --format mocks: a file that is not a HAR",
    ["generate", "--format", "mocks", "not.har.json"],
    /^qadaddy: not\.har\.json: This is not a HAR file\.\n$/u,
  ],
  [
    "generate --format mocks: a file that is not there",
    ["generate", "--format", "mocks", "nowhere.har.json"],
    /^qadaddy: nowhere\.har\.json: There is no such file\.\n$/u,
  ],
  [
    "generate --format mocks with --visual, which needs a page",
    ["generate", "--format", "mocks", "--visual", "a.har.json"],
    /^qadaddy: --visual .*--format browser only\.\n$/u,
  ],
  [
    "generate --format openapi: a file with no calls",
    ["generate", "--format", "openapi", "none.har.json"],
    /^qadaddy: No OpenAPI file: there is no call that it can describe\.\n$/u,
  ],
  [
    "generate --format openapi: a file that is not a HAR, after a good one",
    ["generate", "--format", "openapi", "a.har.json", "not.har.json"],
    /^qadaddy: not\.har\.json: This is not a HAR file\.\n$/u,
  ],
  [
    "generate --format openapi with --accessibility, which needs a page",
    ["generate", "--format", "openapi", "--accessibility", "a.har.json"],
    /^qadaddy: --accessibility .*--format browser only\.\n$/u,
  ],
  [
    "run --refusals: a file without a refusal test after a good one",
    ["run", "--refusals", "a.har.json", "open.har.json"],
    /^qadaddy: open\.har\.json: No refusal test/u,
  ],
  [
    "run with --browser and --refusals",
    ["run", "--browser", "--refusals", "clicks.har.json"],
    /^qadaddy: Use --browser or --refusals, not both\.\n$/u,
  ],
  ...["--browser", "--refusals"].map((other): Wrong => [
    `run with --twice and ${other}`,
    ["run", "--twice", other, "clicks.har.json"],
    new RegExp(
      `^qadaddy: --twice runs the API test, so it cannot be used with ${other}\\.\\n$`,
      "u"
    ),
  ]),
  ...[[], ["--refusals"], ["--twice"]].map((other): Wrong => [
    `run with --visual and ${other[0] ?? "no --browser"}`,
    ["run", "--visual", ...other, "clicks.har.json"],
    /^qadaddy: --visual compares pictures of the pages, so it goes with --browser only\.\n$/u,
  ]),
  ...["playwright", "typescript", "bash", "k6", "refusals"].map(
    (format): Wrong => [
      `generate with --visual and --format ${format}`,
      ["generate", "--visual", "--format", format, "clicks.har.json"],
      /^qadaddy: --visual compares pictures of the pages, so it goes with --format browser only\.\n$/u,
    ]
  ),
  [
    "generate with --visual and no format",
    ["generate", "--visual", "clicks.har.json"],
    /^qadaddy: --visual compares pictures/u,
  ],
  ...[[], ["--refusals"], ["--twice"]].map((other): Wrong => [
    `run with --accessibility and ${other[0] ?? "no --browser"}`,
    ["run", "--accessibility", ...other, "clicks.har.json"],
    /^qadaddy: --accessibility looks for problems on the pages, so it goes with --browser only\.\n$/u,
  ]),
  ...["playwright", "typescript", "bash", "k6", "refusals"].map(
    (format): Wrong => [
      `generate with --accessibility and --format ${format}`,
      ["generate", "--accessibility", "--format", format, "clicks.har.json"],
      /^qadaddy: --accessibility looks for problems on the pages, so it goes with --format browser only\.\n$/u,
    ]
  ),
  ...[[], ["--visual"]].map((other): Wrong => [
    `run --browser ${other.join(" ")} with --accept-problems and no --accessibility`,
    ["run", "--browser", ...other, "--accept-problems", "clicks.har.json"],
    /^qadaddy: --accept-problems writes down what --accessibility finds, so it goes with --accessibility only\.\n$/u,
  ]),
  [
    "generate with --accept-problems, which runs nothing",
    [
      "generate",
      "--format",
      "browser",
      "--accessibility",
      "--accept-problems",
      "clicks.har.json",
    ],
    /^qadaddy: .*--accept-problems.*\n$/u,
  ],
  ...[["--browser=opera"], ["--browser", "opera"], ["--browser"]].map(
    (option): Wrong => [
      `run --visual in a browser that Playwright does not have: ${option.join(" ")}`,
      ["run", "--browser", "--visual", "clicks.har.json", "--", ...option],
      /^qadaddy: Use --browser with chromium, firefox, webkit or all\.\n$/u,
    ]
  ),
  [
    "run --visual: a path with a word that Playwright would fill in",
    ["run", "--browser", "--visual", "{platform}/clicks.har.json"],
    /^qadaddy: \{platform\}\/clicks\.har\.json: Playwright would replace \{platform\} in the path of the pictures\. Rename it\.\n$/u,
  ],
  ["run --twice without a file", ["run", "--twice"], USAGE],
  [
    "run --twice: a wrong file after a good one",
    ["run", "--twice", "a.har.json", "not.har.json"],
    /^qadaddy: not\.har\.json: This is not a HAR file\.\n$/u,
  ],
  [
    "run --browser: a file without clicks after a good one",
    ["run", "--browser", "clicks.har.json", "a.har.json"],
    /^qadaddy: a\.har\.json: No browser test: no clicks/u,
  ],
  [
    "run --browser: two files of one name",
    ["run", "--browser", "clicks.har.json", "folder/clicks.har.json"],
    /would both become clicks\.spec\.ts/u,
  ],
  ...["generate", "run", "ci"].flatMap((command): Wrong[] => [
    [
      `${command}: a file that is missing`,
      [command, "recordings/*.har.json"],
      /^qadaddy: recordings\/\*\.har\.json: There is no such file\.\n$/u,
    ],
    [
      `${command}: a folder`,
      [command, "folder"],
      /^qadaddy: folder: This is a folder, not a file\.\n$/u,
    ],
    [
      `${command}: a file that is not a HAR`,
      [command, "not.har.json"],
      /^qadaddy: not\.har\.json: This is not a HAR file\.\n$/u,
    ],
    [
      `${command}: a file of a newer QADaddy`,
      [command, "newer.har.json"],
      /^qadaddy: newer\.har\.json: This file was made by a newer QADaddy\.\n$/u,
    ],
    [
      `${command}: a file with no requests`,
      [command, "none.har.json"],
      /^qadaddy: none\.har\.json: There are no requests to replay in this file\.\n$/u,
    ],
    [
      `${command}: a file with left-out requests only`,
      [command, "left-out.har.json"],
      /^qadaddy: left-out\.har\.json: There are no requests to replay in this file\.\n$/u,
    ],
  ]),
  ...["run", "ci"].flatMap((command): Wrong[] => [
    [
      `${command}: a wrong file after a good one`,
      [command, "a.har.json", "not.har.json"],
      /^qadaddy: not\.har\.json: This is not a HAR file\.\n$/u,
    ],
    [
      `${command}: two files of one name`,
      [command, "a.har.json", "folder/a.har.json"],
      /^qadaddy: a\.har\.json and folder\/a\.har\.json would both become a\.spec\.ts\. Rename one\.\n$/u,
    ],
  ]),
  [
    "run: names that differ only in case or in signs",
    ["run", "my room.har.json", "folder/My-Room.har"],
    /^qadaddy: my room\.har\.json and folder\/My-Room\.har would both become My-Room\.spec\.ts\. Rename one\.\n$/u,
  ],
];

for (const [reason, args, message] of WRONG) {
  test(`${reason}: one line, code 2, and nothing is written`, async () => {
    const folder = makeProject();
    mkdirSync(path.join(folder, ".git"));
    const leftOut = fromHar(
      readFileSync(path.join(FIXTURES, "demo-action-chain.har.json"), "utf-8")
    ).entries.filter(({ request }) => request.url.includes("_rsc"));
    const files: Record<string, string> = {
      "a.har.json": saved(),
      "b.har.json": saved(),
      "folder/a.har.json": saved(),
      "my room.har.json": saved(),
      "folder/My-Room.har": saved(),
      "not.har.json": "hello",
      "clicks.har.json": clicked(),
      "folder/clicks.har.json": clicked(),
      "{platform}/clicks.har.json": clicked(),
      "old.har.json": withoutLocators(),
      "open.har.json": saved({
        entries: fromHar(saved()).entries.filter(({ request }) =>
          request.url.includes("/sign-in")
        ),
      }),
      "newer.har.json": '{"log":{"entries":[],"_QADaddy":{"version":2}}}',
      "none.har.json": NO_STEPS,
      "left-out.har.json": JSON.stringify({ log: { entries: leftOut } }),
    };
    for (const [name, text] of Object.entries(files)) {
      write(folder, name, text);
    }

    const { code, stdout, stderr } = await cli(args, {
      cwd: folder,
      env: { QADADDY_PASSWORD: "x" },
    });

    assert.deepEqual([code, stdout], [2, ""], stderr);
    assert.match(stderr, message);
    assert.equal(existsSync(path.join(folder, ".qadaddy")), false);
    assert.equal(existsSync(path.join(folder, ".github")), false);
  });
}

test("run in a folder without @playwright/test: one line, code 2, and nothing is written", async () => {
  const folder = makeProject({ hasPlaywright: false });
  write(folder, "a.har.json", saved());

  const { code, stdout, stderr } = await cli(["run", "a.har.json"], {
    cwd: folder,
    env: { QADADDY_PASSWORD: "x" },
  });

  assert.deepEqual([code, stdout], [2, ""]);
  assert.equal(
    stderr,
    "qadaddy: @playwright/test is not installed here. Run: npm install -D @playwright/test\n"
  );
  assert.equal(existsSync(path.join(folder, ".qadaddy")), false);
});

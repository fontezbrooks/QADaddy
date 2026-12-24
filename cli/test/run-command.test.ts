// What a test that `qadaddy run` wrote says of how to run it again: in its first lines, and when a token has expired. No file that a person
// would have to save is named there. Playwright is a stand-in that prints how it was started.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, before, after } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { RUN } from "../../extension/lib/plan.ts";
import { fromHar, toHar } from "../../extension/lib/recording.ts";
import type { RecordedAction } from "../../extension/lib/types.ts";
import {
  get,
  harEntry,
  itemAt,
  jwt,
  loadCsrfEntries,
  there,
} from "../../extension/test/helpers.ts";

const CLI = fileURLToPath(
  new URL("../../dist/cli/qadaddy.js", import.meta.url)
);
const NO_SHELL = process.platform === "win32" ? "no such shell" : false;
const ENV = {
  QADADDY_PASSWORD: "x",
  QADADDY_X_ACCESS_TOKEN: "old",
  QADADDY_EMAIL_2: "second@example.com",
  QADADDY_PASSWORD_2: "y",
};
const KINDS: [flags: string[], variables: string[]][] = [
  [[], ["QADADDY_X_ACCESS_TOKEN", "QADADDY_PASSWORD"]],
  [
    ["--refusals"],
    [
      "QADADDY_X_ACCESS_TOKEN",
      "QADADDY_PASSWORD",
      "QADADDY_EMAIL_2",
      "QADADDY_PASSWORD_2",
    ],
  ],
  // the page of the browser test gets its own token, so this test has no command for a new one
  [["--browser"], ["QADADDY_PASSWORD"]],
];

const FAKE_CLI =
  "const { QADADDY_X_ACCESS_TOKEN, QADADDY_EMAIL_2, QADADDY_PASSWORD_2, BASE_URL } = process.env; console.log(JSON.stringify({ args: process.argv.slice(2), QADADDY_X_ACCESS_TOKEN, QADADDY_EMAIL_2, QADADDY_PASSWORD_2, BASE_URL }));";
const FAKE_LIBRARY =
  "module.exports = { chromium: { launch: async () => ({ close: async () => {} }) } };";

/** A recording with a sign-in, records for a second user, clicks, and a token that says when it ends. */
const expiring = (): string => {
  const entries = loadCsrfEntries();
  const signIn = Date.parse(
    String(
      there(
        entries.find(({ request }) => request.url.includes("/sign-in")),
        "the sign-in"
      ).startedDateTime
    )
  );
  const at = (seconds: number): string =>
    new Date(signIn - seconds * 1000).toISOString();
  const page = "http://localhost:3000/sign-in";
  const actions: RecordedAction[] = [
    { at: at(9), page, kind: "open" },
    {
      at: at(2),
      page,
      kind: "fill",
      element: { tag: "input", name: "Password" },
      field: "password",
      isPassword: true,
      value: "demo-password",
      locator: { by: "label", name: "Password" },
    },
    {
      at: at(0.1),
      page,
      kind: "click",
      element: { tag: "button", name: "Sign in" },
      locator: { by: "role", role: "button", name: "Sign in" },
    },
  ];
  const report = {
    ...harEntry({
      url: "http://localhost:3000/api/reports",
      headers: { "X-Access-Token": jwt({ exp: Date.UTC(2026, 0, 2) / 1000 }) },
      response: { ok: true },
    }),
    startedDateTime: at(-60),
  };
  return toHar(
    {
      ...fromHar('{"log":{"entries":[]}}'),
      entries: [...entries, report],
      actions,
    },
    { version: "0.1.0" }
  ).text;
};

let dir: string;
before(() => {
  dir = mkdtempSync(path.join(tmpdir(), "qadaddy-command-"));
});
after(() => rmSync(dir, { recursive: true, force: true }));

/** A new folder with the stand-in for Playwright and the recording under each of these names. */
const makeProject = (...names: string[]): string => {
  const folder = path.join(dir, randomUUID());
  const fake = path.join(folder, "node_modules/@playwright/test");
  mkdirSync(fake, { recursive: true });
  writeFileSync(
    path.join(fake, "package.json"),
    '{"name":"@playwright/test","exports":{".":"./index.js","./cli":"./cli.js"}}'
  );
  writeFileSync(path.join(fake, "index.js"), FAKE_LIBRARY);
  writeFileSync(path.join(fake, "cli.js"), FAKE_CLI);
  for (const name of names) {
    writeFileSync(path.join(folder, name), expiring());
  }
  return folder;
};

// A BASE_URL of the shell that runs these tests would be in each command.
const start = async (
  program: string,
  args: string[],
  cwd: string,
  env: Record<string, string> = ENV
): Promise<string> => {
  const { stdout } = await promisify(execFile)(program, args, {
    cwd,
    env: { ...process.env, BASE_URL: undefined, ...env },
    maxBuffer: 1e8,
  });
  return stdout;
};
const cli = (folder: string, ...args: string[]): Promise<string> =>
  start(process.execPath, [CLI, ...args], folder);
const written = (folder: string, name = "rooms"): string =>
  readFileSync(path.join(folder, `.qadaddy/${name}.spec.ts`), "utf-8");

/** The text of the test that `run` writes for the recording "rooms.har.json". */
const textOfRun = (...args: string[]): Promise<string> =>
  textOfRunWith({}, ...args);
/** The same, with more in the environment of the run. */
const textOfRunWith = async (
  env: Record<string, string>,
  ...args: string[]
): Promise<string> => {
  const folder = makeProject("rooms.har.json");
  await start(
    process.execPath,
    [CLI, "run", "rooms.har.json", ...args],
    folder,
    { ...ENV, ...env }
  );
  return written(folder);
};
/** The command at the top of a test, and the one for a new token or undefined. */
const commandsIn = (
  text: string
): { top: string; renewal: string | undefined } => ({
  top: there(
    /^\/\/ .* or newer.*?: {2}(?<command>.*)$/mu.exec(text)?.[1],
    "the command at the top"
  ),
  renewal: /Network tab and run: {2}(?<command>.*)",$/mu.exec(text)?.[1],
});
const shown = (names: string[], token = ""): string =>
  names
    .map((name) => `${name}='${name === token ? "<new token>" : "..."}' `)
    .join("");

for (const [flags, variables] of KINDS) {
  const name = ["run", ...flags].join(" ");
  const command = ["npx qadaddy run", ...flags, "rooms.har.json"].join(" ");

  test(`the test that "${name}" writes names no file that is not there, in its first lines and for a new token`, async () => {
    const text = await textOfRun(...flags);

    for (const { file } of Object.values(RUN)) {
      assert.ok(!text.includes(file), file);
    }
    assert.doesNotMatch(text, /Save as|npx playwright test/u);
  });

  test(`the commands in the test that "${name}" writes start the same run again`, async () => {
    const { top, renewal } = commandsIn(await textOfRun(...flags));

    assert.equal(top, `${shown(variables)}${command}`);
    assert.equal(
      renewal,
      variables.includes("QADADDY_X_ACCESS_TOKEN")
        ? `${shown(variables, "QADADDY_X_ACCESS_TOKEN")}${command}`
        : undefined
    );
  });

  test(`"${name}" writes what generate prints, but for the lines with a command`, async () => {
    const folder = makeProject("rooms.har.json");
    const format = itemAt([...flags, "--playwright"], 0).slice(2);
    const generated = await cli(
      folder,
      "generate",
      "rooms.har.json",
      "--format",
      format
    );
    const printed = generated.split("\n");
    await cli(folder, "run", ...flags, "rooms.har.json");

    const [, ...lines] = written(folder).split("\n");
    const changed = printed.filter((line, index) => line !== lines[index]);
    assert.equal(lines.length, printed.length);
    assert.ok(
      changed.every((line) =>
        line.includes(
          `npx playwright test ${RUN[format === "browser" || format === "refusals" ? format : "playwright"].file}`
        )
      ),
      changed.join("\n")
    );
    assert.equal(changed.length, flags.includes("--browser") ? 1 : 2);
  });
}

// ---------- BASE_URL, when the run was given one ----------

const MARKER = "http://internal-system.test:4999";
// The SHA-256 of what `run` wrote for this recording before its commands had BASE_URL (9b9fc86), made again for the prefix QADADDY_.
const WRITTEN: Record<string, string> = {
  run: "e42ffa9b4a0ed1bc86766ec7283ff082f3eeb28dd8d5f64c2138cbaf794c7b7e",
  "run --refusals":
    "8daa19975a5d0bda7600c4abcceda1163aa7f23df66f41c6a33e400aafb6c006",
  "run --browser":
    "58f005b3d9aee1a5592c6ae028add74f6b3d89c2dfcb005aa1a221f5c672522b",
};
const sha256 = (text: string): string =>
  createHash("sha256").update(text).digest("hex");

for (const [flags, variables] of KINDS) {
  const name = ["run", ...flags].join(" ");
  const command = `BASE_URL='...' ${["npx qadaddy run", ...flags, "rooms.har.json"].join(" ")}`;

  test(`"${name}" with BASE_URL set shows it in the first lines of the test`, async () => {
    const { top } = commandsIn(
      await textOfRunWith({ BASE_URL: MARKER }, ...flags)
    );

    assert.equal(top, `${shown(variables)}${command}`);
  });

  if (variables.includes("QADADDY_X_ACCESS_TOKEN")) {
    test(`"${name}" with BASE_URL set shows it in the command for a new token`, async () => {
      const { renewal } = commandsIn(
        await textOfRunWith({ BASE_URL: MARKER }, ...flags)
      );

      assert.equal(
        renewal,
        `${shown(variables, "QADADDY_X_ACCESS_TOKEN")}${command}`
      );
    });
  }

  test(`the address in BASE_URL is nowhere in the test that "${name}" writes`, async () => {
    const text = await textOfRunWith({ BASE_URL: MARKER }, ...flags);

    assert.ok(!text.includes("internal-system"));
    assert.ok(
      text.includes(
        'const BASE_URL = process.env.BASE_URL ?? "http://localhost:3000";'
      )
    );
  });

  test(`"${name}" without BASE_URL writes the same bytes as before`, async () => {
    assert.equal(sha256(await textOfRun(...flags)), WRITTEN[name]);
  });
}

test("an empty BASE_URL is shown too: the test does not take the recorded address for it", async () => {
  const text = await textOfRunWith({ BASE_URL: "" });

  assert.match(
    commandsIn(text).top,
    / BASE_URL='\.\.\.' npx qadaddy run rooms\.har\.json$/u
  );
  assert.match(text, /const BASE_URL = process\.env\.BASE_URL \?\? /u);
});

test("the address of a second system is shown as well, and no other variable with such a name", async () => {
  const { top } = commandsIn(
    await textOfRunWith({
      BASE_URL_2: MARKER,
      BASE_URL: MARKER,
      BASE_URL_OLD: MARKER,
      MY_BASE_URL: MARKER,
    })
  );

  assert.ok(
    top.endsWith(
      " QADADDY_PASSWORD='...' BASE_URL='...' BASE_URL_2='...' npx qadaddy run rooms.har.json"
    ),
    top
  );
});

test(
  "the copied command gives BASE_URL to the test",
  { skip: NO_SHELL },
  async () => {
    const folder = makeProject("rooms.har.json");
    await start(
      process.execPath,
      [CLI, "run", "--refusals", "rooms.har.json"],
      folder,
      { ...ENV, BASE_URL: MARKER }
    );
    const command = commandsIn(written(folder)).top.replace(
      "BASE_URL='...'",
      "BASE_URL='http://localhost:4998'"
    );

    const again: unknown = JSON.parse(
      await start(
        "sh",
        [
          "-c",
          command.replace("npx qadaddy", `'${process.execPath}' '${CLI}'`),
        ],
        folder
      )
    );

    assert.equal(get(again, "BASE_URL"), "http://localhost:4998");
  }
);

test("the first lines still say what the run needs", async () => {
  assert.match(
    await textOfRun(),
    /^\/\/ Run it again with @playwright\/test 1\.50 or newer: {2}/mu
  );
  assert.match(
    await textOfRun("--browser"),
    /^\/\/ Run it again with @playwright\/test 1\.50 or newer and its Chromium \(npx playwright install chromium\): {2}/mu
  );
});

test(
  "the copied command for a new token starts the same test with the same options and the new token",
  { skip: NO_SHELL },
  async () => {
    const name = "Sam's room (2).har.json";
    const options = ["--grep", "a 'b' $HOME", "--retries=2", "--headed"];
    for (const flags of [[], ["--refusals"]]) {
      const folder = makeProject(name, "other.har.json");
      const first: unknown = JSON.parse(
        await cli(
          folder,
          "run",
          ...flags,
          "other.har.json",
          name,
          "--",
          ...options
        )
      );
      const line = there(
        /^ {4}QADADDY_X_ACCESS_TOKEN: (?<value>".*"),$/mu.exec(
          written(folder, "Sam-s-room-2")
        )?.[1],
        "the line for a new token"
      );
      const command = there(
        String(JSON.parse(line)).split("run:  ")[1],
        "the command"
      );

      const again: unknown = JSON.parse(
        await start(
          "sh",
          [
            "-c",
            command.replace("npx qadaddy", `'${process.execPath}' '${CLI}'`),
          ],
          folder
        )
      );

      const args = [
        "test",
        "--config",
        path.join(".qadaddy", "playwright.config.mjs"),
        ...options,
      ];
      assert.deepEqual(first, {
        args,
        QADADDY_X_ACCESS_TOKEN: "old",
        QADADDY_EMAIL_2: ENV.QADADDY_EMAIL_2,
        QADADDY_PASSWORD_2: ENV.QADADDY_PASSWORD_2,
      });
      const second =
        flags.length > 0
          ? { QADADDY_EMAIL_2: "...", QADADDY_PASSWORD_2: "..." }
          : {
              QADADDY_EMAIL_2: ENV.QADADDY_EMAIL_2,
              QADADDY_PASSWORD_2: ENV.QADADDY_PASSWORD_2,
            };
      assert.deepEqual(again, {
        args,
        QADADDY_X_ACCESS_TOKEN: "<new token>",
        ...second,
      });
      assert.match(
        written(folder, "Sam-s-room-2"),
        /Made by "qadaddy run" from Sam's room \(2\)\.har\.json/u
      );
    }
  }
);

test("a command leaves out --shard: it shares out the recordings of a run, and the command has one", async () => {
  for (const shard of [["--shard=2/3"], ["--shard", "2/3"]]) {
    const { top, renewal } = commandsIn(
      await textOfRun("--", ...shard, "--retries", "2")
    );

    for (const command of [
      top,
      there(renewal, "the command for a new token"),
    ]) {
      assert.ok(
        command.endsWith(" npx qadaddy run rooms.har.json -- --retries 2"),
        command
      );
    }
  }
});

test("the value of an option that holds a secret is not in the test: its name is, with a placeholder", async () => {
  const cases: [options: string[], shown: string][] = [
    [["--api-token=hidden-1", "-x"], "--api-token='...' -x"],
    [["--api-token", "hidden-1", "-x"], "--api-token '...' -x"],
    [["PASSWORD=hidden-1", "-x"], "PASSWORD='...' -x"],
    [["Authorization: Bearer hidden-1", "-x"], "Authorization='...' -x"],
  ];
  for (const [options, wanted] of cases) {
    const text = await textOfRun("--", ...options);

    assert.ok(!text.includes("hidden-1"), wanted);
    assert.ok(
      commandsIn(text).top.endsWith(
        ` npx qadaddy run rooms.har.json -- ${wanted}`
      ),
      commandsIn(text).top
    );
  }
});

test(
  "a line end in the name of a recording or in an option does not end the comment at the top",
  { skip: NO_SHELL },
  async () => {
    for (const end of ["\n", "\r", "\u2028", "\u2029"]) {
      for (const flags of [[], ["--refusals"], ["--browser"]]) {
        const folder = makeProject(`a${end}b.har.json`);
        await cli(
          folder,
          "run",
          ...flags,
          `a${end}b.har.json`,
          "--",
          "--grep",
          `c${end}d`
        );

        const lines = written(folder, "a-b").split(/[\n\r\u2028\u2029]/u);
        const top = lines.slice(
          0,
          lines.findIndex((line) => line.startsWith("import "))
        );
        assert.ok(
          top.every((line) => line.startsWith("// ")),
          top.join("\n")
        );
      }
    }
  }
);

// The SHA-256 of what `generate` printed for this recording before `run` got commands of its own (f093e43). The refusal test is not here:
// its command for a new token now has the second user in it, see refusals.test.ts.
const PRINTED = {
  playwright:
    "6706e800d488312c29bdc6684e61ca3d5e5ec6970b38c4e073cf8c3c23db39e9",
  browser: "284d0f692967e225746bb3d9cbf6ee77ba395ae57dab95ea331b69dccb26d5e8",
  typescript:
    "34f35210410c6ebb835fe02afc4a324525cc7793f32a16551eaf4355045d5f2e",
  bash: "31071c83316ca3041e51db7147f7e8ed8de2acdeed1a4e39d24e0c4136b62b37",
};

for (const [format, hash] of Object.entries(PRINTED)) {
  test(`generate --format ${format} prints the same as before for a recording with a token that expires`, async () => {
    const printed = await cli(
      makeProject("rooms.har.json"),
      "generate",
      "rooms.har.json",
      "--format",
      format
    );

    assert.equal(sha256(printed), hash);
  });
}

// `generate` knows of no run. The refusal test is as 9b9fc86 printed it.
for (const [format, hash] of Object.entries({
  ...PRINTED,
  refusals: "7baca0c2b55fd63490453612014ad0b4107420db2600343b3c4af2a222795010",
})) {
  test(`generate --format ${format} prints the same as before, also with BASE_URL set`, async () => {
    const args = [CLI, "generate", "rooms.har.json", "--format", format];
    const printed = await start(
      process.execPath,
      args,
      makeProject("rooms.har.json"),
      { ...ENV, BASE_URL: MARKER }
    );

    assert.equal(sha256(printed), hash);
  });
}

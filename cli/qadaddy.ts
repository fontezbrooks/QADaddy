#!/usr/bin/env node
import { spawn } from "node:child_process";
// The command line tool: reads saved recordings, prints their scripts and runs them with the Playwright of the
// current project, as API tests or in a browser. It holds arguments, files and messages only. The engine is the one of the panel, in extension/lib/.
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { constants } from "node:os";
import nodePath from "node:path";
import { parseArgs } from "node:util";

import type { Accessibility } from "../extension/lib/browser-accessibility.ts";
import type { BrowserTest } from "../extension/lib/browser-test.ts";
import {
  buildPlan,
  cookieNote,
  requiredNames,
} from "../extension/lib/codegen.ts";
import { expected } from "../extension/lib/correlate.ts";
import { signInNote } from "../extension/lib/plan.ts";
import {
  GENERATORS,
  browserTest,
  chainOf,
  refusalTest,
  tickedValues,
  usedCleanUps,
} from "../extension/lib/recording.ts";
import { SAME_ACCOUNT } from "../extension/lib/refusal-test.ts";
import type { RefusalTest } from "../extension/lib/refusal-test.ts";
import type { Recording } from "../extension/lib/types.ts";
import { checkAxe, checkKnownProblems, knownFrom } from "./accessibility.ts";
import { cleanUpNotes } from "./calls.ts";
import { explainCertificate } from "./certificate.ts";
import { writeCi } from "./ci.ts";
import { commandOf } from "./command.ts";
import { codeOf, messageOf } from "./errors.ts";
import { MADE as MADE_FAILURE } from "./failure-text.ts";
import { writeFailures } from "./failure.ts";
import { pictureRun } from "./pictures.ts";
import type { PictureRun } from "./pictures.ts";
import {
  checkBrowser,
  chromiumOf,
  findPlaywright,
  projectRequire,
} from "./playwright.ts";
import { printMocks, printOpenApi, printPostman } from "./print.ts";
import { fromFile, sayLines } from "./read.ts";
import { BOX, makeBox } from "./sealed.ts";
import type { Box } from "./sealed.ts";
import {
  FOLDER,
  SESSION,
  SESSION_REFUSED,
  checkSessionPlace,
  ignoreInGit,
  usedSession,
  writeSession,
} from "./session.ts";
import type { Address } from "./session.ts";
import { firstPage, shownAddresses, signIn, usesSession } from "./sign-in.ts";
import { runTwice } from "./twice.ts";
import type { Ended } from "./twice.ts";

const USAGE =
  "Usage: qadaddy generate <file> [--format playwright|typescript|bash|k6|browser|refusals|mocks|postman] [--visual] [--accessibility], or qadaddy generate <file...> --format openapi, or qadaddy run [--browser [--visual] [--accessibility [--accept-problems]]|--refusals|--twice] <file...> [-- <Playwright options>], or qadaddy ci <file...>, or qadaddy sign-in <file>";
const HELP = `${USAGE}

  run               sends the recorded calls as API tests
  run --browser     repeats the recorded clicks in a browser
    --visual        also compares a picture of each page with the one of the first run, which lies beside the recording.
                    The first run makes the pictures and is not green. Look at them before you commit them: personal data can be in them.
    --accessibility also looks for accessibility problems on each page, with axe, and fails on each that is not known yet. axe finds only a part
                    of them: a run that passes does not mean that the site is accessible. Install @axe-core/playwright next to @playwright/test.
                    --accept-problems writes what it finds as known into a file beside the recording, and nothing else writes there.
  run --twice       sends the recorded calls two times, one run after the other, and names each step that works only once.
                    Both runs create their records, so use a test system only. The calls that are marked as clean-up delete theirs again.
  run --refusals    also sends calls that the API must refuse: without sign-in, without the CSRF token, and as another user.
                    That last one needs a second account, in QADADDY_EMAIL_2 and QADADDY_PASSWORD_2. A call that is not refused does its work,
                    so use a test system only, with accounts made for testing.
  generate          prints the test or script and runs nothing. --visual and --accessibility go with --format browser
    --format k6     prints a load test that you start yourself, with k6 run. In it many users send the recorded calls at the same time
                    and make real records, so use a test system only.
    --format mocks  prints a file that the routeFromHAR() of Playwright answers calls from, so a test of a page runs without its API.
                    It holds the recorded answers of the kept origins, and never a secret that was found. A call that cannot be in it is named.
    --format openapi prints a first draft of the OpenAPI description of the API, from one or more recordings of it, with links for the ids
                    that go from one call into the next. It holds no value that was recorded. The names of fields and the fixed parts of the
                    addresses are in it.
    --format postman prints a collection that Postman and Bruno import, in which the ids go from one request into the next. Each secret is
                    an empty variable that you fill in. Other recorded values are in it, so read it before you share it.
  ci                writes a workflow for GitHub Actions that runs the recordings on each push and once a day. It sends nothing,
                    and it never writes over a file. Each run makes real records, so use a test system only.
  sign-in           opens a browser at the first page of the recording. Sign in there in any way the site offers, then close the window:
                    the session is saved in .qadaddy/session.json, and .qadaddy/ is added to .gitignore. run then sends its cookies as
                    QADADDY_COOKIE where a recording has no sign-in that it can replay. A QADADDY_COOKIE that is set wins. The file can act
                    as you, so keep it to yourself. It ends with 0 when the session is saved, and with 2 when it is not.

A run ends with 0 when all tests pass, 1 when one fails, and 2 when the command itself is wrong.`;
// Playwright ends with 1 when a test fails
const FAILED = 1;
const WRONG_CALL = 2;
const CONFIG = "playwright.config.mjs";
const RESULTS = "results";
// The first words of each file `run` writes. Only a file that starts with them is removed or written over.
const MADE = '// Made by "qadaddy run"';
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

type Format = keyof typeof GENERATORS | "browser" | "refusals";
const isFormat = (format: string): format is Format =>
  Object.hasOwn(GENERATORS, format) ||
  format === "browser" ||
  format === "refusals";

/** What a browser test does besides the clicks. */
interface Extras {
  isVisual?: boolean;
  accessibility?: Accessibility | undefined;
}
/** `needed` are the variables that the script cannot do without. */
type Script = { text: string; needed: string[] } | BrowserTest | RefusalTest;
/** A file of a run and the name of the test that it becomes. */
interface NamedFile {
  file: string;
  name: string;
}
type Read = Script & { addresses: Address[]; recording: Recording };
type Test = NamedFile & Read;

// The addresses that a script sends to, as { name, origin, cookie }: the variable that can change one, the recorded one, and the variable of
// the recorded cookie, which is null for an address that keeps the cookies its sign-in gets.
const addressesOf = (recording: Recording): Address[] => {
  const { steps, activeLinks } = chainOf(recording);
  const { bases, sent } = buildPlan(steps, activeLinks, true);
  return bases
    .filter(({ name }) => sent.some(({ base }) => base === name))
    .map(({ name, origin, cookie }) => ({ name, origin, cookie }));
};

// { text, needed }: the script, and the variables it cannot do without. As in the panel, a variable has the recorded value as its default,
// and one that is set wins; a file that an older version cleaned has no value to give, so its script asks for each. A refusal test has
// more: its `calls`, its `notes` and what it needs a second account for, `second`. `again` is the command line of a run, which the test
// then names in place of a file to save.
const scriptOf = (
  recording: Recording,
  format: Format,
  again?: string,
  extras: Extras = {}
): Script => {
  if (format === "browser" || format === "refusals") {
    const script =
      format === "browser"
        ? browserTest(recording, {
            redact: recording.isCleaned,
            again,
            ...extras,
          })
        : refusalTest(recording, { redact: recording.isCleaned, again });
    if (script.run === null) {
      throw new Error(script.text.replace("// ", "").trim());
    }
    return script;
  }
  const { steps, activeLinks } = chainOf(recording);
  if (steps.every(({ leftOut }) => leftOut)) {
    throw new Error("There are no requests to replay in this file.");
  }
  const { isCleaned: redact } = recording;
  const typed = tickedValues(recording);
  return {
    text: GENERATORS[format](steps, activeLinks, {
      redact,
      skipFields: recording.skipFields,
      typed,
      cleanUp: usedCleanUps(recording),
      again,
    }),
    // what the script would stop at, so that the run stops before it starts
    needed: requiredNames(buildPlan(steps, activeLinks, redact, typed), redact),
  };
};

/** The script of the recording in a file. */
const readScript = (
  file: string,
  format: Format,
  again?: string,
  extras?: Extras
): Read =>
  fromFile(file, (recording) => ({
    ...scriptOf(recording, format, again, extras),
    addresses: addressesOf(recording),
    recording,
  }));

/** Says on stderr which marks for clean-up have no effect, so that nobody counts on them. */
const sayCleanUp = (
  file: string,
  recording: Recording,
  format: Format
): void => {
  const other = format === "refusals" ? "refusal" : "browser";
  const notes = cleanUpNotes(
    recording,
    Object.hasOwn(GENERATORS, format) ? undefined : other
  );
  sayLines(notes.map((note) => `${file}: ${note}`));
};

/**
 * Says on stderr which step signs in, in the words of the panel. For a script that sends the cookie the browser had, also the panel's
 * note on it. The browser test keeps its cookies in the browser, so that note is not about it.
 */
const saySignIn = (
  file: string,
  recording: Recording,
  format: Format
): void => {
  const { steps, activeLinks } = chainOf(recording);
  const notes = [
    signInNote(steps, activeLinks, recording.isCleaned),
    format === "browser" ? "" : cookieNote(steps),
  ];
  sayLines(
    notes.filter((note) => note !== "").map((note) => `${file}: ${note}`)
  );
};

/** Throws when something is asked for that needs a page, together with a test that opens none. */
const checkExtras = (
  { visual, accessibility }: { visual: boolean; accessibility: boolean },
  isBrowser: boolean,
  option: string
): void => {
  if (visual && !isBrowser) {
    throw new Error(
      `--visual compares pictures of the pages, so it goes with ${option} only.`
    );
  }
  if (accessibility && !isBrowser) {
    throw new Error(
      `--accessibility looks for problems on the pages, so it goes with ${option} only.`
    );
  }
};

// ---------- generate ----------

const generate = (args: string[]): void => {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      format: { type: "string", default: "playwright" },
      visual: { type: "boolean", default: false },
      accessibility: { type: "boolean", default: false },
    },
  });
  const { format } = values;
  const [file] = positionals;
  if (file === undefined || (positionals.length > 1 && format !== "openapi")) {
    throw new Error(USAGE);
  }
  if (
    format !== "mocks" &&
    format !== "openapi" &&
    format !== "postman" &&
    !isFormat(format)
  ) {
    throw new Error(
      `Unknown format "${format}". Use playwright, typescript, bash, k6, browser, refusals, mocks, openapi or postman.`
    );
  }
  checkExtras(values, format === "browser", "--format browser");
  if (format === "openapi") {
    printOpenApi(positionals);
    return;
  }
  if (format === "mocks") {
    printMocks(file);
    return;
  }
  if (format === "postman") {
    printPostman(file);
    return;
  }
  const { text, recording } = readScript(file, format, undefined, {
    isVisual: values.visual,
    accessibility: values.accessibility ? {} : undefined,
  });
  saySignIn(file, recording, format);
  sayCleanUp(file, recording, format);
  process.stdout.write(text);
};

// ---------- run ----------

/** "recordings/my room.har.json" -> "my-room.spec.ts", with no sign that has a meaning in a Playwright pattern. */
const testName = (file: string): string => {
  const name = nodePath
    .basename(file)
    .replace(/(?:\.har)?\.json$|\.har$/iu, "")
    .normalize("NFC")
    .replaceAll(/[^\p{L}\p{N}._-]+/gu, "-")
    .replaceAll(/^[.-]+|-+$/gu, "");
  return `${name || "recording"}.spec.ts`;
};

/** [{ file, name }] for the files of a run. Throws when two would become one test. A Mac does not tell "A" from "a" in a file name. */
const nameTests = (files: string[]): NamedFile[] =>
  files.map((file, index) => {
    const name = testName(file);
    const other = files
      .slice(0, index)
      .find(
        (earlier) => testName(earlier).toLowerCase() === name.toLowerCase()
      );
    if (other !== undefined) {
      throw new Error(
        `${other} and ${file} would both become ${name}. Rename one.`
      );
    }
    return { file, name };
  });

const checkVariables = (tests: Test[], env: NodeJS.ProcessEnv): void => {
  // GitHub Actions gives '' for a secret that is not set
  const missing = [...new Set(tests.flatMap(({ needed }) => needed))].filter(
    (name) => !env[name]
  );
  if (missing.length > 0) {
    throw new Error(
      `Not set in the environment: ${missing.join(", ")}. The test needs a value for each.`
    );
  }
};

const plain = (address: string): string => address.trim().toLowerCase();

/**
 * What a refusal test tests in this run, and what it cannot, as lines. Throws when both accounts are the same one, and when nothing is left to test.
 */
const untested = ({
  file,
  name,
  calls,
  notes,
  noSignIn,
  summary,
  second,
}: NamedFile & RefusalTest): string[] => {
  const { QADADDY_EMAIL_2 = "" } = process.env;
  const missing = ["QADADDY_EMAIL_2", "QADADDY_PASSWORD_2"].filter(
    (variable) => !process.env[variable]
  );
  const start = `${file}: NOT tested as another user:`;
  const account = second.firstAddress;
  // `account.name` is null when the recorded address is in no variable.
  if (
    account !== null &&
    missing.length === 0 &&
    plain(QADADDY_EMAIL_2) ===
      plain(
        (account.name === null ? undefined : process.env[account.name]) ??
          account.value
      )
  ) {
    throw new Error(`${file}: ${SAME_ACCOUNT}`);
  }
  const lacksAccount = second.calls > 0 && missing.length > 0;
  const account2 = lacksAccount
    ? `${start} ${second.calls} call${second.calls === 1 ? "" : "s"}. Set ${missing.join(" and ")} to a second test account.`
    : "";
  if (lacksAccount && calls.length === second.calls) {
    throw new Error(`${account2} There is nothing else to test.`);
  }
  return [
    ...(noSignIn === "" ? [] : [`${file}: ${noSignIn}`]),
    `${file}: ${summary}${notes.length === 0 ? "" : ` What is not tested, and why, is at the top of ${nodePath.join(FOLDER, name)}.`}`,
    ...(second.reason === "" ? [] : [`${start} ${second.reason}`]),
    ...(account2 === "" ? [] : [account2]),
  ];
};

const isMadeByRun = (path: string): boolean => {
  const text = readFileSync(path, "utf-8");
  return text.startsWith(MADE) || text.startsWith(MADE_FAILURE);
};

const inFolder = (name: string): string => nodePath.join(FOLDER, name);

// With it the process of Playwright keeps what the API answers, see watch.ts. Without the variable, or when it cannot be loaded, the tests run all the same.
const watchLines = (): string =>
  `if (process.env.${BOX}) {
  try {
    const { watch } = await import(${JSON.stringify(new URL("watch.js", import.meta.url).href)});
    watch(await import("@playwright/test"));
  } catch {}
}
`;

/** Writes the config of a run of the tests with these names, and gives its path. */
const writeConfig = (
  names: string[],
  isWatched: boolean,
  projects?: PictureRun["projects"]
): string => {
  // The config of the project is not used: its test folder would hide these tests, and a trace would hold the password.
  // One worker, because recordings often share an account.
  const config = {
    testDir: ".",
    testMatch: names,
    workers: 1,
    outputDir: `./${RESULTS}`,
    use: { trace: "off" },
    projects,
  };
  writeFileSync(
    inFolder(CONFIG),
    `${MADE}, and made again on each run.\n${isWatched ? watchLines() : ""}export default ${JSON.stringify(config, null, 2)};\n`
  );
  return inFolder(CONFIG);
};

/** The whole file of a test. */
const testText = ({ file, text }: Test): string =>
  `${MADE} from ${file.replaceAll(/\s+/gu, " ")}, and made again on each run.\n${text}`;

/** Writes the tests into FOLDER. Files that `run` did not make are left alone, the config too. */
const writeTests = (tests: Test[]): void => {
  const foreign = [CONFIG, ...tests.map(({ name }) => name)]
    .map(inFolder)
    .find((path) => existsSync(path) && !isMadeByRun(path));
  if (foreign) {
    throw new Error(
      `${foreign} is not a file that qadaddy made. Move it away first.`
    );
  }

  mkdirSync(FOLDER, { recursive: true });
  const old = readdirSync(FOLDER, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() && /\.(?:spec\.ts|failure\.md)$/u.test(entry.name)
    )
    .map(({ name }) => inFolder(name));
  for (const path of old.filter(isMadeByRun)) {
    rmSync(path);
  }

  if (!existsSync(inFolder(".gitignore"))) {
    writeFileSync(inFolder(".gitignore"), "*\n");
  }
  for (const test of tests) {
    writeFileSync(inFolder(test.name), testText(test));
  }
};

// ---------- starting Playwright ----------

/** The addresses that the calls of these tests go to in this run. */
const sentTo = (tests: Test[]): string[] => [
  ...new Set(
    tests.flatMap(({ addresses }) =>
      addresses.map(({ name, origin }) => process.env[name] || origin)
    )
  ),
];

/** Starts Playwright and waits for its end. A signal is passed on, so that no process stays behind. */
const play = async (
  playwright: string,
  config: string,
  options: string[],
  env = process.env
): Promise<Ended> => {
  const child = spawn(
    process.execPath,
    [playwright, "test", "--config", config, ...options],
    { stdio: "inherit", env }
  );
  let wasStopped = false;
  const pass = (signal: NodeJS.Signals): void => {
    wasStopped = true;
    child.kill(signal);
  };
  for (const signal of SIGNALS) {
    process.on(signal, pass);
  }
  await once(child, "exit");
  for (const signal of SIGNALS) {
    process.off(signal, pass);
  }
  const { exitCode, signalCode } = child;
  return {
    code:
      exitCode ??
      128 +
        constants.signals[
          expected(signalCode ?? undefined, "an exit code or a signal")
        ],
    wasStopped,
  };
};

// ---------- the files for an AI tool ----------

type PlayTests = (
  names: string[],
  options: string[],
  env?: NodeJS.ProcessEnv
) => Promise<Ended>;

/** Writes a file for each recording that failed, and says where it is. */
const tellFailures = (tests: Test[], options: string[], box: Box): void => {
  const played = tests.map((test) => ({
    ...test,
    text: testText(test),
    hasOptions: options.length > 0,
  }));
  sayLines(writeFailures(played, box.read(), FOLDER));
};

/** Plays the API tests, writes the files for those that failed, and gives the exit code. Nothing that goes wrong with a file changes the code. */
const playWatched = async (
  tests: Test[],
  options: string[],
  playTests: PlayTests
): Promise<number> => {
  const names = tests.map(({ name }) => name);
  let box: Box | undefined;
  let fault: unknown;
  try {
    box = makeBox();
  } catch (error) {
    fault = error;
  }
  const { code, wasStopped } = await playTests(names, options, {
    ...process.env,
    ...(box === undefined ? {} : { [BOX]: box.address }),
  });
  try {
    if (code === FAILED && !wasStopped && box !== undefined) {
      tellFailures(tests, options, box);
    }
  } catch (error) {
    fault = error;
  }
  box?.remove();
  if (code === FAILED && fault !== undefined) {
    console.error(
      `qadaddy: No file for an AI tool was written: ${codeOf(fault)}. The result of the tests is the same.`
    );
  }
  return code;
};

/** The kind of test that the options of a run ask for. Throws when they do not go together. */
const testFormat = (chosen: {
  browser: boolean;
  refusals: boolean;
  twice: boolean;
  visual: boolean;
  accessibility: boolean;
  "accept-problems": boolean;
}): Format => {
  const { browser, refusals, twice } = chosen;
  if (browser && refusals) {
    throw new Error("Use --browser or --refusals, not both.");
  }
  if (twice && (browser || refusals)) {
    throw new Error(
      `--twice runs the API test, so it cannot be used with --${browser ? "browser" : "refusals"}.`
    );
  }
  checkExtras(chosen, browser, "--browser");
  if (chosen["accept-problems"] && !chosen.accessibility) {
    throw new Error(
      "--accept-problems writes down what --accessibility finds, so it goes with --accessibility only."
    );
  }
  const apiFormat = refusals ? "refusals" : "playwright";
  return browser ? "browser" : apiFormat;
};

/** Only the option lets a test write down the known problems, and not a variable that is left in the terminal. */
const acceptEnv = (isAccepting: boolean): NodeJS.ProcessEnv => ({
  ...process.env,
  QADADDY_ACCEPT_PROBLEMS: isAccepting ? "1" : "",
});

const run = async (args: string[]): Promise<void> => {
  const end = args.indexOf("--");
  const [own, options]: [own: string[], options: string[]] =
    end === -1 ? [args, []] : [args.slice(0, end), args.slice(end + 1)];
  const { values, positionals: files } = parseArgs({
    args: own,
    allowPositionals: true,
    options: {
      browser: { type: "boolean", default: false },
      refusals: { type: "boolean", default: false },
      twice: { type: "boolean", default: false },
      visual: { type: "boolean", default: false },
      accessibility: { type: "boolean", default: false },
      "accept-problems": { type: "boolean", default: false },
    },
  });
  if (files.length === 0) {
    throw new Error(USAGE);
  }
  const format = testFormat(values);
  const kind = [
    ...(format === "playwright" ? [] : [`--${format}`]),
    ...(values.visual ? ["--visual"] : []),
    ...(values.accessibility ? ["--accessibility"] : []),
  ];
  // All of it is checked before anything is written or started.
  const tests = nameTests(files).map((test) => ({
    ...test,
    ...readScript(test.file, format, commandOf([test.file], kind, options), {
      isVisual: values.visual,
      accessibility: values.accessibility
        ? { known: knownFrom(FOLDER, test.file) }
        : undefined,
    }),
  }));
  const visual = values.visual
    ? pictureRun(
        tests.map((test) => ({ pictures: [], ...test })),
        options,
        { home: FOLDER, results: inFolder(RESULTS) }
      )
    : undefined;
  if (values.accessibility) {
    checkKnownProblems(files, values["accept-problems"]);
  }
  const session = usedSession(tests, format === "browser");
  checkVariables(tests, { ...process.env, ...session.env });
  const gaps = tests.flatMap((test) =>
    "noSignIn" in test ? untested(test) : []
  );
  const playwright = findPlaywright();
  if (values.accessibility) {
    checkAxe(projectRequire.resolve);
  }
  if (values.browser) {
    await checkBrowser(options);
  }
  writeTests(tests);
  for (const gap of gaps) {
    console.error(`qadaddy: ${gap}`);
  }
  sayLines(session.lines);
  for (const { file, recording } of tests) {
    sayCleanUp(file, recording, format);
  }
  let isRefusalTold = false;
  const playOnly: PlayTests = async (names, more, env) => {
    const ended = await play(
      playwright,
      writeConfig(names, env !== undefined && BOX in env, visual?.projects),
      more,
      { ...(env ?? process.env), ...session.env }
    );
    if (ended.code === FAILED && session.isUsed && !isRefusalTold) {
      isRefusalTold = true;
      sayLines([SESSION_REFUSED]);
    }
    return ended;
  };
  const playTests: PlayTests = async (names, more, env) => {
    const ended = await playOnly(names, more, env);
    // In the browser test the browser makes the calls, and it has its own list of whom to trust.
    if (ended.code === FAILED && !values.browser) {
      await explainCertificate(sentTo(tests));
    }
    return ended;
  };
  if (values.twice) {
    process.exitCode = await runTwice(tests, options, playTests);
    return;
  }
  if (format !== "playwright") {
    const names = tests.map(({ name }) => name);
    const { code } = await playTests(
      names,
      visual?.options ?? options,
      values.accessibility ? acceptEnv(values["accept-problems"]) : undefined
    );
    process.exitCode = code;
    const accept = [...options, "--update-snapshots"];
    sayLines(visual?.tell(commandOf(files, kind, accept)) ?? []);
    return;
  }
  process.exitCode = await playWatched(tests, options, playOnly);
  // After the lines on the files: it is the one that tells how to repair this.
  if (process.exitCode === FAILED) {
    await explainCertificate(sentTo(tests));
  }
};

// ---------- ci ----------

/** Writes the workflow for the recordings. All of them are read before anything is written. */
const ci = (args: string[]): void => {
  const { positionals: files } = parseArgs({
    args,
    allowPositionals: true,
    options: {},
  });
  if (files.length === 0) {
    throw new Error(USAGE);
  }
  const recordings = nameTests(files).map(({ file }) => ({
    file,
    recording: readScript(file, "playwright").recording,
  }));
  // The workflow has the files that links lead to, and its run names the tests after those.
  nameTests(files.map((file) => realpathSync.native(file)));
  writeCi(recordings);
  for (const { file, recording } of recordings) {
    sayCleanUp(file, recording, "playwright");
  }
};

// ---------- sign-in ----------

const SAVED = `Saved the session in ${SESSION}. It can act as you, so keep it to yourself: git ignores it. qadaddy run sends it where a recording has no sign-in that it can replay.`;

/** Opens a window at the first page of the recording, and saves the session once the person signed in and closed it. Checks all first. */
const signInCommand = async (args: string[]): Promise<void> => {
  const { positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {},
  });
  const [file] = positionals;
  if (file === undefined || positionals.length > 1) {
    throw new Error(USAGE);
  }
  const { page, addresses } = fromFile(file, (recording) => {
    const { steps, activeLinks } = chainOf(recording);
    const { bases } = buildPlan(steps, activeLinks, true);
    return {
      addresses: addressesOf(recording),
      page: firstPage(recording, bases, process.env),
    };
  });
  checkSessionPlace();
  findPlaywright();
  await checkBrowser(["--headed"]);
  ignoreInGit();
  sayLines([
    `Sign in at ${shownAddresses(page)} in the window that opens, in any way the site offers. Then close the window: the session is saved when it closes.`,
    ...(usesSession(addresses)
      ? []
      : [
          `${file}: The script of this recording sends no recorded cookie, so qadaddy run does not send the saved session for it.`,
        ]),
  ]);
  writeSession(await signIn(chromiumOf(), page));
  sayLines([SAVED]);
};

// ---------- start ----------

/** Says in one line what is wrong. */
const stop = (error: unknown): void => {
  const message = messageOf(error);
  console.error(
    message === USAGE ? USAGE : `qadaddy: ${message.split("\n")[0]}`
  );
  process.exitCode = WRONG_CALL;
};

const [command = "", ...args] = process.argv.slice(2);
try {
  if (["--help", "-h", "help"].includes(command)) {
    console.log(HELP);
  } else if (command === "generate") {
    generate(args);
  } else if (command === "run") {
    await run(args);
  } else if (command === "ci") {
    ci(args);
  } else if (command === "sign-in") {
    await signInCommand(args);
  } else {
    throw new Error(USAGE);
  }
} catch (error) {
  stop(error);
}

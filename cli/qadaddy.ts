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
import { createRequire } from "node:module";
import { isIP } from "node:net";
import { constants } from "node:os";
import nodePath from "node:path";
import { connect } from "node:tls";
import { parseArgs } from "node:util";

import type { BrowserTest } from "../extension/lib/browser-test.ts";
import { buildPlan } from "../extension/lib/codegen.ts";
import { expected, isObject } from "../extension/lib/correlate.ts";
import { SECRET_FIELD, SECRET_HEADER } from "../extension/lib/plan.ts";
import {
  GENERATORS,
  browserTest,
  chainOf,
  fromHar,
  refusalTest,
  tickedValues,
  usedCleanUps,
} from "../extension/lib/recording.ts";
import { SAME_ACCOUNT } from "../extension/lib/refusal-test.ts";
import type { RefusalTest } from "../extension/lib/refusal-test.ts";
import { shellQuote } from "../extension/lib/shell.ts";
import type { PlannedBase, Recording } from "../extension/lib/types.ts";
import { cleanUpNotes } from "./calls.ts";
import { writeCi } from "./ci.ts";
import { MADE as MADE_FAILURE } from "./failure-text.ts";
import { writeFailures } from "./failure.ts";
import { noteRun } from "./last-run.ts";
import { BOX, makeBox } from "./sealed.ts";
import type { Box } from "./sealed.ts";
import { runTwice } from "./twice.ts";
import type { Ended } from "./twice.ts";

const USAGE =
  "Usage: qadaddy generate <file> [--format playwright|typescript|bash|k6|browser|refusals], or qadaddy run [--browser|--refusals|--twice] <file...> [-- <Playwright options>], or qadaddy ci <file...>";
const HELP = `${USAGE}

  run               sends the recorded calls as API tests
  run --browser     repeats the recorded clicks in a browser
  run --twice       sends the recorded calls two times, one run after the other, and names each step that works only once.
                    Both runs create their records, so use a test system only. The calls that are marked as clean-up delete theirs again.
  run --refusals    also sends calls that the API must refuse: without sign-in, without the CSRF token, and as another user.
                    That last one needs a second account, in QADADDY_EMAIL_2 and QADADDY_PASSWORD_2. A call that is not refused does its work,
                    so use a test system only, with accounts made for testing.
  generate          prints the test or script and runs nothing
    --build-label   lets the TypeScript script send the number of the build, BUILD_NUMBER, in the header X-Build of each call
    --format k6     prints a load test that you start yourself, with k6 run. In it many users send the recorded calls at the same time
                    and make real records, so use a test system only.
  ci                writes a workflow for GitHub Actions that runs the recordings on each push and once a day. It sends nothing,
                    and it never writes over a file. Each run makes real records, so use a test system only.

A run ends with 0 when all tests pass, 1 when one fails, and 2 when the command itself is wrong.`;
// Playwright ends with 1 when a test fails
const FAILED = 1;
const WRONG_CALL = 2;
const FOLDER = ".qadaddy";
const CONFIG = "playwright.config.mjs";
// The first words of each file `run` writes. Only a file that starts with them is removed or written over.
const MADE = '// Made by "qadaddy run"';
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
const FILE_ERRORS: Record<string, string> = {
  ENOENT: "There is no such file.",
  EISDIR: "This is a folder, not a file.",
  EACCES: "This file may not be read.",
};

type Format = keyof typeof GENERATORS | "browser" | "refusals";
const isFormat = (format: string): format is Format =>
  Object.hasOwn(GENERATORS, format) ||
  format === "browser" ||
  format === "refusals";

type Address = Pick<PlannedBase, "name" | "origin">;
/** `needed` are the variables that the script cannot do without. */
type Script = { text: string; needed: string[] } | BrowserTest | RefusalTest;
/** A file of a run and the name of the test that it becomes. */
interface NamedFile {
  file: string;
  name: string;
}
type Read = Script & { addresses: Address[]; recording: Recording };
type Test = NamedFile & Read;

// Anything can be thrown, so an error is looked at field by field.
const errorFields = (error: unknown): Record<string, unknown> =>
  expected(isObject(error) ? error : undefined, "an error");
const codeOf = (error: unknown): string => String(errorFields(error).code);
const messageOf = (error: unknown): string =>
  String(errorFields(error).message);

// The addresses that a script sends to, as { name, origin }: the variable that can change one, and the recorded one.
const addressesOf = (recording: Recording): Address[] => {
  const { steps, activeLinks } = chainOf(recording);
  const { bases, sent } = buildPlan(steps, activeLinks, true);
  return bases
    .filter(({ name }) => sent.some(({ base }) => base === name))
    .map(({ name, origin }) => ({ name, origin }));
};

// { text, needed }: the script, and the variables it cannot do without. Secrets are read from the environment, also when the
// file still holds them. A refusal test has more: its `calls`, its `notes` and what it needs a second account for, `second`.
// `again` is the command line of a run, which the test then names in place of a file to save.
const scriptOf = (
  recording: Recording,
  format: Format,
  again?: string,
  buildLabel = false
): Script => {
  if (format === "browser" || format === "refusals") {
    const script = (format === "browser" ? browserTest : refusalTest)(
      recording,
      { again }
    );
    if (script.run === null) {
      throw new Error(script.text.replace("// ", "").trim());
    }
    return script;
  }
  const { steps, activeLinks } = chainOf(recording);
  if (steps.every(({ leftOut }) => leftOut)) {
    throw new Error("There are no requests to replay in this file.");
  }
  return {
    text: GENERATORS[format](steps, activeLinks, {
      redact: true,
      skipFields: recording.skipFields,
      typed: tickedValues(recording),
      cleanUp: usedCleanUps(recording),
      again,
      buildLabel,
    }),
    needed: [],
  };
};

/** The script of the recording in a file. Throws an Error that names the file. */
const readScript = (
  file: string,
  format: Format,
  again?: string,
  buildLabel = false
): Read => {
  try {
    // TextDecoder drops a byte order mark, as the panel does.
    const recording = fromHar(new TextDecoder().decode(readFileSync(file)));
    return {
      ...scriptOf(recording, format, again, buildLabel),
      addresses: addressesOf(recording),
      recording,
    };
  } catch (error) {
    throw new Error(
      `${file}: ${FILE_ERRORS[codeOf(error)] ?? messageOf(error)}`,
      { cause: error }
    );
  }
};

/** Says on stderr which marks for clean-up have no effect, so that nobody counts on them. A recorded name starts no line of its own. */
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
  for (const note of notes) {
    console.error(
      `qadaddy: ${file}: ${note.replaceAll(/[\p{Cc}\u2028\u2029]+/gu, " ")}`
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
      "build-label": { type: "boolean", default: false },
    },
  });
  const [file] = positionals;
  if (file === undefined || positionals.length !== 1) {
    throw new Error(USAGE);
  }
  if (!isFormat(values.format)) {
    throw new Error(
      `Unknown format "${values.format}". Use playwright, typescript, bash, k6, browser or refusals.`
    );
  }
  const hasLabel = values["build-label"];
  if (hasLabel && values.format !== "typescript") {
    console.error("qadaddy: --build-label needs --format typescript.");
    process.exitCode = FAILED;
    return;
  }
  const { text, recording } = readScript(
    file,
    values.format,
    undefined,
    hasLabel
  );
  sayCleanUp(file, recording, values.format);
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

const shellWord = (text: string): string =>
  /^[\w./-][\w./:=@%+,-]*$/u.test(text) ? text : shellQuote(text);
const isSecretName = (name: string): boolean =>
  SECRET_FIELD.test(name) || SECRET_HEADER.test(name);
const HIDDEN = "'...'";

/** The options for Playwright as the command in a test shows them, without the value of one whose name says that it is a secret. */
const shownOptions = (options: string[]): string[] =>
  options.flatMap((option, index) => {
    const before = options[index - 1] ?? "";
    // It shares out the recordings of a run, and the command has only one: each part but the first would be empty.
    if (/^--shard(?:=|$)/u.test(option) || before === "--shard") {
      return [];
    }
    if (
      /^--?[\w-]+$/u.test(before) &&
      isSecretName(before.replace(/^-+/u, ""))
    ) {
      return [HIDDEN];
    }
    const [, dashes = "", name = ""] =
      /^(?<dashes>-*)(?<name>[\w-]+)\s*[=:]/u.exec(option) ?? [];
    return [
      isSecretName(name) ? `${dashes}${name}=${HIDDEN}` : shellWord(option),
    ];
  });

// The addresses that this run was given, BASE_URL, BASE_URL_2 and so on, without their values: one can name an internal system. An empty
// one is among them, because the test does not take the recorded address for it either.
const givenAddresses = (): string[] =>
  Object.keys(process.env)
    .filter((name) => /^BASE_URL(?:_\d+)?$/u.test(name))
    .toSorted()
    .map((name) => `${name}=${HIDDEN}`);

/** The command that makes and starts the test of one recording again, as a person types it. */
const commandOf = (file: string, format: Format, options: string[]): string => {
  const shown = shownOptions(options);
  return [
    ...givenAddresses(),
    "npx qadaddy run",
    ...(format === "playwright" ? [] : [`--${format}`]),
    shellWord(file),
    ...(shown.length === 0 ? [] : ["--", ...shown]),
  ].join(" ");
};

const projectRequire = createRequire(
  nodePath.join(process.cwd(), "package.json")
);

const findPlaywright = (): string => {
  try {
    return projectRequire.resolve("@playwright/test/cli");
  } catch {
    throw new Error(
      "@playwright/test is not installed here. Run: npm install -D @playwright/test"
    );
  }
};

/** What is used of Playwright itself. It is the one of the project, so its own types are not here. */
interface Playwright {
  chromium: {
    executablePath: () => string;
    launch: () => Promise<{ close: () => Promise<void> }>;
  };
}

/** Whether Playwright has no browser to start. Only a start tells for sure. What else is wrong with it, Playwright says itself. */
const lacksBrowser = async (isHeaded: boolean): Promise<boolean> => {
  const { chromium }: Playwright = projectRequire("@playwright/test");
  // another program than the one without a window
  if (isHeaded) {
    return !existsSync(chromium.executablePath());
  }
  try {
    const browser = await chromium.launch();
    await browser.close();
    return false;
  } catch (error) {
    return messageOf(error).includes("Executable doesn't exist");
  }
};

const checkBrowser = async (options: string[]): Promise<void> => {
  // another one than Chromium
  if (options.some((option) => /^--browser(?:=|$)/u.test(option))) {
    return;
  }
  if (
    await lacksBrowser(
      options.some((option) => /^--(?:headed|ui|debug)\b/u.test(option))
    )
  ) {
    throw new Error(
      "The browser of Playwright is not installed. Run: npx playwright install chromium"
    );
  }
};

const checkVariables = (tests: Test[]): void => {
  // GitHub Actions gives '' for a secret that is not set
  const missing = [...new Set(tests.flatMap(({ needed }) => needed))].filter(
    (name) => !process.env[name]
  );
  if (missing.length > 0) {
    throw new Error(
      `Not set in the environment: ${missing.join(", ")}. A recorded secret is never in a test.`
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
const writeConfig = (names: string[], isWatched: boolean): string => {
  // The config of the project is not used: its test folder would hide these tests, and a trace would hold the password.
  // One worker, because recordings often share an account.
  const config = {
    testDir: ".",
    testMatch: names,
    workers: 1,
    outputDir: "./results",
    use: { trace: "off" },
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

// ---------- a certificate that Node does not trust ----------

// Not among them: one that has expired or is for another address. No setting of Node's trust changes that.
const NOT_TRUSTED = new Set([
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "CERT_UNTRUSTED",
]);
const ANSWER_MS = 5000;

/** Whether Node refuses the certificate of an address. Only says hello to it, with the check that every call of the test makes. */
const isNotTrusted = async (origin: string): Promise<boolean> => {
  if (!URL.canParse(origin) || new URL(origin).protocol !== "https:") {
    return false;
  }
  const { hostname, port } = new URL(origin);
  const host = hostname.replaceAll(/^\[|\]$/gu, "");
  const socket = connect({
    host,
    port: Number(port || 443),
    ...(isIP(host) ? {} : { servername: host }),
  });
  try {
    await once(socket, "secureConnect", {
      signal: AbortSignal.timeout(ANSWER_MS),
    });
    return false;
  } catch (error) {
    return NOT_TRUSTED.has(codeOf(error));
  } finally {
    socket.destroy();
  }
};

/** How this Node can be told to trust what the computer trusts. The variable is there since 22.19 and 24.6, the option since 22.15 and 23.8. */
const howToTrust = (): string => {
  const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);
  const ownFile =
    "NODE_EXTRA_CA_CERTS=<file>, the certificate of your company or of the site as a .pem file";
  if (
    process.env.NODE_USE_SYSTEM_CA === "1" ||
    /--use-system-ca/u.test(process.env.NODE_OPTIONS ?? "")
  ) {
    return `The computer does not trust it either. Set ${ownFile}`;
  }
  const hasVariable =
    major > 24 || (major === 24 && minor >= 6) || (major === 22 && minor >= 19);
  if (hasVariable) {
    return `Set NODE_USE_SYSTEM_CA=1 and run it again: then Node trusts what the computer trusts. If that does not help, set ${ownFile}`;
  }
  return process.allowedNodeEnvironmentFlags.has("--use-system-ca")
    ? `Set NODE_OPTIONS=--use-system-ca and run it again: then Node trusts what the computer trusts. (Node 22.19, 24.6 and newer also know NODE_USE_SYSTEM_CA=1.) If that does not help, set ${ownFile}`
    : `Set ${ownFile}, and run it again. Or use Node 22.19, 24.6 or newer with NODE_USE_SYSTEM_CA=1: then Node trusts what the computer trusts`;
};

/** Says after a run that failed when an address has a certificate that Node does not trust: then no call got through to it. */
const explainCertificate = async (tests: Test[]): Promise<void> => {
  const origins = [
    ...new Set(
      tests.flatMap(({ addresses }) =>
        addresses.map(({ name, origin }) => process.env[name] || origin)
      )
    ),
  ];
  const refused = await Promise.all(origins.map(isNotTrusted));
  for (const origin of origins.filter((_, index) => refused[index])) {
    console.error(
      `qadaddy: Node does not trust the certificate of ${new URL(origin).host}, so no call got through to it. A browser can trust it all the same, for example on a work computer whose company looks into web traffic. ${howToTrust()}.`
    );
  }
};

// ---------- starting Playwright ----------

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
    again: commandOf(test.file, "playwright", options),
  }));
  for (const line of writeFailures(played, box.read(), FOLDER)) {
    console.error(
      `qadaddy: ${line.replaceAll(/[\p{Cc}\u2028\u2029]+/gu, " ")}`
    );
  }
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

const run = async (args: string[]): Promise<void> => {
  const end = args.indexOf("--");
  const [own, options]: [own: string[], options: string[]] =
    end === -1 ? [args, []] : [args.slice(0, end), args.slice(end + 1)];
  const { values, positionals: files } = parseArgs({
    args: own,
    allowPositionals: true,
    options: {
      browser: { type: "boolean" },
      refusals: { type: "boolean" },
      twice: { type: "boolean" },
    },
  });
  if (files.length === 0) {
    throw new Error(USAGE);
  }
  if (values.browser && values.refusals) {
    throw new Error("Use --browser or --refusals, not both.");
  }
  if (values.twice && (values.browser || values.refusals)) {
    throw new Error(
      `--twice runs the API test, so it cannot be used with --${values.browser ? "browser" : "refusals"}.`
    );
  }
  const apiFormat = values.refusals ? "refusals" : "playwright";
  const format = values.browser ? "browser" : apiFormat;
  // All of it is checked before anything is written or started.
  const tests = nameTests(files).map((test) => ({
    ...test,
    ...readScript(test.file, format, commandOf(test.file, format, options)),
  }));
  checkVariables(tests);
  const gaps = tests.flatMap((test) =>
    "noSignIn" in test ? untested(test) : []
  );
  const playwright = findPlaywright();
  if (values.browser) {
    await checkBrowser(options);
  }
  writeTests(tests);
  const { BUILD_NUMBER } = process.env;
  if (BUILD_NUMBER) {
    noteRun(BUILD_NUMBER, files);
  }
  for (const gap of gaps) {
    console.error(`qadaddy: ${gap}`);
  }
  for (const { file, recording } of tests) {
    sayCleanUp(file, recording, format);
  }
  const playOnly: PlayTests = (names, more, env) =>
    play(
      playwright,
      writeConfig(names, env !== undefined && BOX in env),
      more,
      env
    );
  const playTests: PlayTests = async (names, more, env) => {
    const ended = await playOnly(names, more, env);
    // In the browser test the browser makes the calls, and it has its own list of whom to trust.
    if (ended.code === FAILED && !values.browser) {
      await explainCertificate(tests);
    }
    return ended;
  };
  if (values.twice) {
    process.exitCode = await runTwice(tests, options, playTests);
    return;
  }
  if (format !== "playwright") {
    const names = tests.map(({ name }) => name);
    const { code } = await playTests(names, options);
    process.exitCode = code;
    return;
  }
  process.exitCode = await playWatched(tests, options, playOnly);
  // After the lines on the files: it is the one that tells how to repair this.
  if (process.exitCode === FAILED) {
    await explainCertificate(tests);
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
  } else {
    throw new Error(USAGE);
  }
} catch (error) {
  stop(error);
}

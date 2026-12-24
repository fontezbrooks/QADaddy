// `qadaddy ci`: writes the workflow for GitHub Actions into the repository around the current folder, and says what has to be set on
// GitHub. It starts nothing and sends nothing. The text of the workflow is made in workflow.ts.

import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import nodePath from "node:path";

import { WRITES, signsIn } from "../extension/lib/clean-up-plan.ts";
import {
  buildPlan,
  numbered,
  requiredNames,
} from "../extension/lib/codegen.ts";
import { isObject } from "../extension/lib/correlate.ts";
import { recordsOf } from "../extension/lib/left-behind.ts";
import {
  browserTest,
  chainOf,
  usedCleanUps,
} from "../extension/lib/recording.ts";
import type { PlannedBase, Recording } from "../extension/lib/types.ts";
import { DAILY, workflowText } from "./workflow.ts";
import type { Job, Variable } from "./workflow.ts";

/** A recording with the path that the person gave. */
export interface NamedRecording {
  file: string;
  recording: Recording;
}
type Address = Pick<PlannedBase, "name" | "origin">;
/**
 * What the tests of one recording need. `from` is the name of an address on GitHub. `secrets` are those that the tests cannot do without,
 * and `overrides` those that the recording holds, which a secret that is set on GitHub replaces.
 */
interface Needs {
  addresses: (Address & Variable)[];
  secrets: string[];
  overrides: string[];
}
interface Tests {
  api: Needs;
  /** null when the recording gives no browser test. */
  browser: Needs | null;
  /** Why one of the two cannot run, when there is a reason to say so. */
  notes: string[];
}
interface Part extends NamedRecording, Tests {
  path: string;
}

const WORKFLOW = ".github/workflows/qadaddy.yml";
const LOCKS = ["package-lock.json", "npm-shrinkwrap.json"];
const PACKAGES = ["qadaddy", "@playwright/test"];
// A line end would end the command or the key of the YAML that a name stands in, and an escape sign would steer a terminal.
const CONTROLS = /[\p{Cc}\u2028\u2029]+/gu;

const { join, dirname, relative, sep } = nodePath;

// ---------- the places ----------

/** A folder and the ones around it up to `top`, the nearest first. */
const upwards = (folder: string, top?: string): string[] => {
  const around = dirname(folder);
  return folder === top || around === folder
    ? [folder]
    : [folder, ...upwards(around, top)];
};
/** The root of the git repository that a folder is in. In a worktree and in a submodule .git is a file. */
const rootOf = (folder: string): string | undefined =>
  upwards(folder).find((one) => existsSync(join(one, ".git")));

/** The folder that `npm ci` has to run in: the nearest one with the file it reads, or else the nearest one with a package.json. */
const projectOf = (folder: string, root: string): string => {
  const folders = upwards(folder, root);
  const nearestWith = (names: string[]): string | undefined =>
    folders.find((one) => names.some((name) => existsSync(join(one, name))));
  return nearestWith(LOCKS) ?? nearestWith(["package.json"]) ?? root;
};

/** A path as GitHub's Linux writes it. */
const posix = (path: string): string => path.split(sep).join("/");

/** The path from the project to a recording, as it is on the disk: Linux tells "A" from "a". Throws when GitHub would not have the file. */
const pathOf = (file: string, root: string, project: string): string => {
  const shown = file.replaceAll(CONTROLS, " ");
  const real = realpathSync.native(file);
  if (rootOf(dirname(real)) !== root) {
    throw new Error(
      `${shown} is not in this repository, so GitHub would not have it. Copy it into the repository first.`
    );
  }
  const path = posix(relative(project, real));
  if (path.search(CONTROLS) !== -1) {
    throw new Error(
      `${shown}: The name has a line end or another control character in it. Rename the file first.`
    );
  }
  return path;
};

// ---------- what the tests need ----------

/** The secrets of a test: `all` that it would ask for, of which it cannot do without `needed`. */
const secretsOf = (
  all: string[],
  needed: string[]
): Pick<Needs, "secrets" | "overrides"> => ({
  secrets: needed,
  overrides: all.filter((name) => !needed.includes(name)),
});

/**
 * What each test of a recording needs. Both begin to count their addresses at BASE_URL, but the first one of the API test is the one of
 * the first call, and the first one of the browser test is the page. So an address has the name of the API test on GitHub, also for
 * the browser test. A file that holds its secrets needs none of them, as `qadaddy run` does not; one that an older version cleaned
 * needs each.
 */
const testsOf = (recording: Recording): Tests => {
  const { steps, activeLinks } = chainOf(recording);
  const { isCleaned } = recording;
  const plan = buildPlan(steps, activeLinks, true);
  const asked = browserTest(recording);
  const test = isCleaned ? asked : browserTest(recording, { redact: false });
  const origins = [
    ...new Set([...plan.bases, ...test.addresses].map(({ origin }) => origin)),
  ];
  const named = (addresses: Address[]): Needs["addresses"] =>
    addresses.map(({ name, origin }) => ({
      name,
      origin,
      from: numbered("BASE_URL", origins.indexOf(origin)),
    }));
  return {
    api: {
      addresses: named(plan.bases),
      ...secretsOf(requiredNames(plan, true), requiredNames(plan, isCleaned)),
    },
    browser:
      test.run === null
        ? null
        : {
            addresses: named(test.addresses),
            ...secretsOf(asked.needed, test.needed),
          },
    notes: [
      ...(plan.blocked.length === 0
        ? []
        : [`The API test cannot pass. ${plan.blocked.slice(1).join(" ")}`]),
      ...(test.run === null && recording.actions.length > 0
        ? [test.text.replace("// ", "").trim()]
        : []),
    ],
  };
};

/** The items whose key no earlier one has. */
const unique = <Item>(items: Item[], keyOf: (item: Item) => string): Item[] =>
  items.filter(
    (item, index) =>
      items.findIndex((other) => keyOf(other) === keyOf(item)) === index
  );

/** The secrets that only override, and that no test needs. */
const overridesOf = (needs: Needs[]): string[] => {
  const needed = new Set(needs.flatMap(({ secrets }) => secrets));
  return [...new Set(needs.flatMap(({ overrides }) => overrides))].filter(
    (name) => !needed.has(name)
  );
};

/** One job for all these recordings. They read the same variables, so each stands there once. One that a test needs is needed by the job. */
const jobOf = (parts: (Needs & { path: string })[]): Job => ({
  files: parts.map(({ path }) => path),
  addresses: unique(
    parts.flatMap(({ addresses }) => addresses),
    ({ name }) => name
  ),
  secrets: [...new Set(parts.flatMap(({ secrets }) => secrets))],
  overrides: overridesOf(parts),
});

/**
 * Throws when recordings cannot share the variables. An address has one name on GitHub, and a job reads each variable from one place. In
 * the API test a variable has the name that it has on GitHub, so only the browser test can read one from two places.
 */
const checkAddresses = (parts: Part[]): void => {
  const uses = parts.flatMap(({ file, api, browser }) => {
    const pages = browser?.addresses ?? [];
    return [
      ...[...api.addresses, ...pages].map(({ origin, from }) => ({
        file,
        what: origin,
        from,
      })),
      ...pages.map(({ name, from }) => ({
        file,
        what: `${name} of the browser test`,
        from,
      })),
    ];
  });
  for (const { file, what, from } of uses) {
    const first = uses.find((use) => use.what === what);
    if (first !== undefined && first.from !== from) {
      throw new Error(
        `${what} is ${first.from} for ${first.file} and ${from} for ${file}, so one of the two would call the wrong address. Write the workflow without ${file}, and add a job of its own for that one by hand.`
      );
    }
  }
};

// ---------- what the person has to know ----------

/** What has to be set on GitHub, one line each. An address is named as it was recorded, because a person cannot tell BASE_URL from BASE_URL_2. */
const settingsOf = (needs: Needs[]): string[] => {
  const addresses = needs.flatMap((one) => one.addresses);
  const recordedAs = (wanted: string): string =>
    [
      ...new Set(
        addresses
          .filter(({ from }) => from === wanted)
          .map(({ origin }) => origin)
      ),
    ].join(" and ");
  return [
    ...unique(addresses, ({ from }) => from).map(
      ({ from }) => `  Variable ${from} (recorded as ${recordedAs(from)})`
    ),
    ...[...new Set(needs.flatMap(({ secrets }) => secrets))].map(
      (name) => `  Secret   ${name}`
    ),
    ...overridesOf(needs).map(
      (name) =>
        `  Secret   ${name} (optional: the run takes the recorded value unless it is set)`
    ),
  ];
};

const HELD =
  "It holds its recorded passwords, cookies and tokens. Once it is committed, whoever can read the repository can read them, in a public repository everyone.";

const records = (count: number): string =>
  `${count} record${count === 1 ? "" : "s"}`;
const CLEAN_UP =
  'To leave nothing behind, delete the records while you record, and mark those calls with "use as clean-up" in the panel.';

/** What each run of a test leaves on the test system, as far as the recording says it. Empty when that is nothing. `cleaned` is the number of calls that run as clean-up. */
const leftBy = (
  recording: Recording,
  test: "API" | "browser",
  cleaned: number
): string => {
  const { steps, activeLinks } = chainOf(recording);
  const { made, left } = recordsOf(steps, buildPlan(steps, activeLinks, true));
  const run = `run of the ${test} test`;
  const advice =
    test === "API"
      ? CLEAN_UP
      : "The marks for clean-up do not count in this test.";
  if (left.length > 0) {
    return `Each ${run} leaves ${records(left.length)} behind, on each push and each day. ${advice}`;
  }
  if (made.length > cleaned) {
    return `Each ${run} makes ${records(made.length)}, and deletes them only when no step fails. ${advice}`;
  }
  const writes = steps.some(
    (step) => step.leftOut === null && WRITES.has(step.method) && !signsIn(step)
  );
  return made.length === 0 && writes
    ? `The recording does not say how many records each ${run} leaves behind: no step was answered with 201 Created for a new record.`
    : "";
};

const warningsOf = ({ file, recording, api, browser, notes }: Part): string[] =>
  [
    [...api.overrides, ...(browser?.overrides ?? [])].length > 0 ? HELD : "",
    ...notes,
    leftBy(recording, "API", usedCleanUps(recording).length),
    browser === null ? "" : leftBy(recording, "browser", 0),
  ].flatMap((text) => (text === "" ? [] : [`${file}: ${text}`]));

/** Says so when the install on GitHub would fail, or would not bring what the run needs. */
const lockWarnings = (project: string): string[] => {
  const lock = LOCKS.map((name) => join(project, name)).find((path) =>
    existsSync(path)
  );
  const text = lock === undefined ? "" : readFileSync(lock, "utf-8");
  const missing = PACKAGES.filter(
    (name) => !text.includes(`"node_modules/${name}"`)
  );
  return missing.length === 0
    ? []
    : [
        `${lock === undefined ? "There is no package-lock.json with" : "package-lock.json does not have"} ${missing.join(" and ")}, so the run on GitHub would fail. Run npm install -D ${PACKAGES.join(" ")}, or change the line "npm ci" when the project has another package manager.`,
      ];
};

// ---------- writing ----------

/** Writes a file that is not there yet. "wx" also refuses a link that leads nowhere. */
const writeNew = (path: string, text: string): void => {
  const shown = posix(relative(process.cwd(), path));
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text, { flag: "wx" });
  } catch (error) {
    const code = isObject(error) ? String(error.code) : "";
    throw new Error(
      code === "EEXIST" && existsSync(dirname(path))
        ? `${shown} is there already, so nothing was written. Move it away first.`
        : `${shown} cannot be written here (${code}).`,
      { cause: error }
    );
  }
};

/** The folders of the repository and of the project in it. Throws when there is no place for a workflow. */
const placesOf = (
  folder: string
): { root: string; project: string; projectPath: string } => {
  const root = rootOf(folder);
  if (root === undefined) {
    throw new Error(
      "This folder is not in a git repository, so there is no place for a workflow. Go into the one that is on GitHub, or run git init first."
    );
  }
  const project = projectOf(folder, root);
  const projectPath = posix(relative(root, project));
  if (projectPath.search(CONTROLS) !== -1 || projectPath.includes("${{")) {
    throw new Error(
      `The name of the folder ${projectPath.replaceAll(CONTROLS, " ")} cannot stand in a workflow. Rename it first.`
    );
  }
  return { root, project, projectPath };
};

/** Writes the workflow for these recordings, and says what it runs, what has to be set on GitHub and what stays behind. Throws before it writes when anything is wrong. */
export const writeCi = (recordings: NamedRecording[]): void => {
  const folder = realpathSync.native(process.cwd());
  const { root, project, projectPath } = placesOf(folder);
  const parts = recordings.map(({ file, recording }): Part => ({
    file,
    recording,
    path: pathOf(file, root, project),
    ...testsOf(recording),
  }));
  checkAddresses(parts);
  const forApi = parts.map(({ path, api }) => ({ ...api, path }));
  const forBrowser = parts.flatMap(({ path, browser }) =>
    browser === null ? [] : [{ ...browser, path }]
  );
  const api = jobOf(forApi);
  const browser = forBrowser.length === 0 ? undefined : jobOf(forBrowser);
  const target = join(root, WORKFLOW);
  writeNew(target, workflowText({ folder: projectPath, api, browser }));

  const lines = [
    `Wrote ${posix(relative(folder, target))}. It runs on each push, ${DAILY} and by hand:`,
    `  API test: ${api.files.join(", ")}`,
    ...(browser === undefined
      ? []
      : [`  Browser test: ${browser.files.join(", ")}`]),
    "",
    "Set this on GitHub first, in the repository under Settings, Secrets and variables, Actions:",
    ...settingsOf([...forApi, ...forBrowser]),
    "BASE_URL is the address of a test system that GitHub can reach, without a slash at the end. Each run makes real records there.",
    "",
    `Then commit ${WORKFLOW}, package.json, package-lock.json and the recordings.`,
  ];
  process.stdout.write(`${lines.join("\n")}\n`);
  for (const warning of [
    ...lockWarnings(project),
    ...parts.flatMap(warningsOf),
  ]) {
    console.error(`qadaddy: ${warning}`);
  }
};

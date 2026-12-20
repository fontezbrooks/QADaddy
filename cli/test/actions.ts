// What the tests of `qadaddy ci` share: the workflow as a YAML reader sees it, and its commands run as GitHub runs them, with a stand-in
// for npx that notes what it was started with.

import { execFile, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

import {
  endOf,
  get,
  listOf,
  parse,
  recordOf,
  stringOf,
  there,
} from "../../extension/test/helpers.ts";

// A reader of the YAML that Ultracite brings along. It is no dependency of this repository, so a test that needs it can be without it.
const yaml = await import("yaml").catch(() => null);
export const NO_YAML =
  yaml === null ? 'the package "yaml" is not installed' : false;
/** What a YAML reader makes of the text. It throws when the text is no valid YAML or has a key twice. */
export const readYaml = (text: string): Record<string, unknown> =>
  recordOf(
    there(yaml, "the package yaml").parse(text, {
      strict: true,
      uniqueKeys: true,
    }),
    "the workflow"
  );

// Set ACTIONLINT to the program, or have it on the PATH. On GitHub, where test.yml gets it, the tests that need it are never skipped: without it
// they fail.
const ACTIONLINT = process.env.ACTIONLINT ?? "actionlint";
const isOnGitHub = process.env.GITHUB_ACTIONS === "true";
export const NO_ACTIONLINT =
  isOnGitHub || spawnSync(ACTIONLINT, ["-version"]).status === 0
    ? false
    : "actionlint is not installed, or not named in ACTIONLINT";
/** What actionlint finds wrong with the workflow. Empty when all is well. `options` are more options for it. */
export const lint = (text: string, options: string[] = []): string => {
  const { stdout, stderr, error } = spawnSync(
    ACTIONLINT,
    ["-no-color", ...options, "-"],
    { input: text, encoding: "utf-8" }
  );
  if (error !== undefined) {
    throw error;
  }
  return stdout + stderr;
};

/** A step with a command, as GitHub starts it: its text, and the variables that only it has. */
export interface RunStep {
  run: string;
  env: Record<string, string>;
}
export const stepsOf = (text: string, job: string): Record<string, unknown>[] =>
  listOf(get(readYaml(text), "jobs", job, "steps"), "the steps").map((step) =>
    recordOf(step, "a step")
  );
/** The step of a job that runs the recordings. */
export const runStepOf = (text: string, job: string): RunStep => {
  const step = there(
    stepsOf(text, job).find(({ run }) => String(run).includes("qadaddy run")),
    "a step that runs the recordings"
  );
  return {
    run: stringOf(step.run, "the command"),
    env: Object.fromEntries(
      Object.entries(recordOf(step.env, "the variables")).map(
        ([name, value]) => [name, String(value)]
      )
    ),
  };
};

/** A text of the workflow after GitHub has put the values in: {{ secrets.A }} becomes the value of "secrets.A", and one that is not set becomes empty. */
export const filledIn = (
  text: string,
  values: Record<string, string>
): string =>
  text.replaceAll(/\$\{\{\s*(?<what>.*?)\s*\}\}/gsu, (_, what: string) => {
    if (!/^(?:secrets|vars|runner)\.\w+$/u.test(what)) {
      throw new Error(`GitHub would work out: ${what}`);
    }
    return values[what] ?? "";
  });

/** How a command ended, and the words with which it started npx, or null when it did not. */
export interface Started {
  code: unknown;
  stdout: string;
  args: string[] | null;
}
/** Runs the step in `folder` as GitHub does on Linux: the text goes into a file, and bash -e runs it. */
export const runAsGitHub = async (
  { run, env }: RunStep,
  folder: string,
  values: Record<string, string>
): Promise<Started> => {
  const bin = path.join(folder, "bin");
  mkdirSync(bin, { recursive: true });
  const note = path.join(bin, "args.json");
  writeFileSync(
    path.join(bin, "npx"),
    `#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(note)}, JSON.stringify(process.argv.slice(2)));\n`
  );
  chmodSync(path.join(bin, "npx"), 0o755);
  const script = path.join(bin, "step.sh");
  writeFileSync(script, filledIn(run, values));
  const ended = await endOf(
    promisify(execFile)("bash", ["-e", script], {
      cwd: folder,
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        ...Object.fromEntries(
          Object.entries(env).map(([name, value]) => [
            name,
            filledIn(value, values),
          ])
        ),
      },
    })
  );
  return {
    code: get(ended, "code"),
    stdout: String(get(ended, "stdout")),
    args: existsSync(note)
      ? listOf(parse(readFileSync(note, "utf-8")), "the arguments").map(String)
      : null,
  };
};

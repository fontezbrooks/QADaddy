// What the tests of `qadaddy run --browser` with --visual or --accessibility share: a project with recordings, the tool run in it, and its pictures.

import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { toHar } from "../../extension/lib/recording.ts";
import type { Entry, RecordedAction } from "../../extension/lib/types.ts";
import { action } from "./browser-entries.ts";
import { NODE_MODULES } from "./browser-project.ts";
import { filesUnder } from "./proxy.ts";
import { ranOf } from "./reading.ts";

const CLI = fileURLToPath(
  new URL("../../dist/cli/qadaddy.js", import.meta.url)
);
// An address or a secret of the computer that runs the tests has no part in them.
const cleanEnv = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name]) => !/^(?:QADADDY_|BASE_URL|CI$)/u.test(name)
  )
);
export const UPDATE = ["--", "--update-snapshots"];

/** A saved recording of a page that a person opened, with these calls and actions. */
export const recordingOf = (
  actions: RecordedAction[],
  entries: Entry[] = []
): string =>
  toHar(
    {
      entries,
      actions: [action("open", 0, {}), ...actions],
      origins: [],
      untickedLinks: [],
      skipFields: [],
      uniqueValues: [],
      cleanUp: [],
      refusals: { statuses: {}, openCalls: [] },
      isCleaned: false,
    },
    { version: "0.1.0" }
  ).text;

/** A project in `dir` with the Playwright of the demo and these recordings, as { name: text }. */
export const projectWith = (
  dir: string,
  recordings: Record<string, string>
): string => {
  const folder = path.join(dir, randomUUID());
  mkdirSync(folder);
  symlinkSync(NODE_MODULES, path.join(folder, "node_modules"));
  writeFileSync(path.join(folder, "package.json"), '{"private":true}');
  for (const [name, text] of Object.entries(recordings)) {
    writeFileSync(path.join(folder, `${name}.har.json`), text);
  }
  return folder;
};

export interface Ended {
  code: unknown;
  /** what Playwright printed */
  stdout: string;
  /** what the tool itself said */
  stderr: string;
}
/** Runs `qadaddy run --browser` in `folder`. */
export const runBrowser = async (
  folder: string,
  args: string[],
  env: NodeJS.ProcessEnv
): Promise<Ended> => {
  const { code, stdout, stderr } = await ranOf(
    promisify(execFile)(process.execPath, [CLI, "run", "--browser", ...args], {
      cwd: folder,
      env: { ...cleanEnv, PLAYWRIGHT_HTML_OPEN: "never", ...env },
    })
  );
  return { code, stdout, stderr };
};
/** Runs `qadaddy run --browser --visual` in `folder`. */
export const runVisual = (
  folder: string,
  args: string[],
  env: NodeJS.ProcessEnv
): Promise<Ended> => runBrowser(folder, ["--visual", ...args], env);

/** The pictures beside a recording, as { name: bytes }. */
export const picturesOf = (
  folder: string,
  name: string
): Record<string, string> =>
  Object.fromEntries(
    filesUnder(path.join(folder, `${name}.har.json-pictures`))
      .filter((file) => file.endsWith(".png"))
      .map((file) => [path.basename(file), readFileSync(file, "base64")])
  );

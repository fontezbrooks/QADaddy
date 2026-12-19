// What the tests of `qadaddy ci` share: a folder that looks like a repository, and what stands in the workflow that the tool wrote there.

import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { toHar } from "../../extension/lib/recording.ts";
import type { Recording } from "../../extension/lib/types.ts";
import { recordingOf } from "../../extension/test/browser-recordings.ts";
import { harEntry } from "../../extension/test/helpers.ts";
import { runStepOf } from "./actions.ts";
import { makeProject, write } from "./tool.ts";

export const FILE = ".github/workflows/qadaddy.yml";
export const LOCK = JSON.stringify({
  packages: { "node_modules/qadaddy": {}, "node_modules/@playwright/test": {} },
});
/** A repository with a project in its root, and these files. */
export const makeRepository = (files: Record<string, string> = {}): string => {
  const folder = makeProject();
  mkdirSync(path.join(folder, ".git"));
  for (const [name, text] of Object.entries({
    "package.json": "{}",
    "package-lock.json": LOCK,
    ...files,
  })) {
    write(folder, name, text);
  }
  return folder;
};
export const workflowIn = (folder: string): string =>
  readFileSync(path.join(folder, FILE), "utf-8");
export const harOf = (recording: Recording, redact = true): string =>
  toHar(recording, { version: "0.2.0", redact }).text;
export const filesOf = (folder: string, job: string): string[] =>
  runStepOf(workflowIn(folder), job)
    .run.split("\n")
    .flatMap((line) => /^ {2}'(?<file>.*)' \\$/u.exec(line)?.[1] ?? []);
export const variablesOf = (
  folder: string,
  job: string
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(runStepOf(workflowIn(folder), job).env).filter(
      ([name]) => !name.startsWith("PLAYWRIGHT_")
    )
  );

/** A recording that only reads, so there is nothing to warn of. */
export const readOf = (url: string): string =>
  harOf(recordingOf([harEntry({ method: "GET", url })], []));
export const READS = readOf("http://localhost:3000/a");

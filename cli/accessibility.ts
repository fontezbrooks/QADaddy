// The known problems of `qadaddy run --browser --accessibility`: where those of a recording lie, and what is checked before the run. The
// written test reads them, and it writes them when the person asks for it. The tool itself writes none.

import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  readFileSync,
} from "node:fs";
import path from "node:path";

import { isObject } from "../extension/lib/correlate.ts";
import { codeOf } from "./errors.ts";

const AXE = "@axe-core/playwright";

const knownFile = (file: string): string =>
  `${path.normalize(file)}-accessibility.json`;

/** The known problems of the recording in `file`, as a test in the folder `home` finds them. */
export const knownFrom = (home: string, file: string): string =>
  path.relative(home, knownFile(file)).split(path.sep).join("/");

const isProblem = (problem: unknown): boolean =>
  isObject(problem) &&
  [problem.page, problem.rule, problem.place].every(
    (text) => typeof text === "string"
  ) &&
  (problem.count === "any" ||
    (Number.isInteger(problem.count) && Number(problem.count) > 0));

const isList = (text: string): boolean => {
  try {
    const { problems } = JSON.parse(text);
    return Array.isArray(problems) && problems.every(isProblem);
  } catch {
    return false;
  }
};

/** Throws when the file cannot be read as known problems. With a broken one each problem would be new, and accepting would write over it. */
const checkKnown = (known: string): void => {
  let text = "";
  try {
    text = new TextDecoder().decode(readFileSync(known));
  } catch (error) {
    throw new Error(
      `${known}: ${codeOf(error) === "EISDIR" ? "This is a folder, not a file." : "This file may not be read."}`,
      { cause: error }
    );
  }
  if (!isList(text)) {
    throw new Error(
      `${known}: This is not a list of known problems. Repair it, or remove it and accept the problems again.`
    );
  }
};

const isLink = (known: string): boolean =>
  lstatSync(known, { throwIfNoEntry: false }) !== undefined;

/** Throws when the test could not write the file. Else that would be known only at the end of the run. */
const checkWritable = (known: string): void => {
  const folder = path.dirname(known);
  try {
    if (existsSync(known)) {
      accessSync(known, constants.W_OK);
      return;
    }
    // It leads to a file that is not there. Whoever handed over the recording can have chosen where.
    if (isLink(known)) {
      throw new Error("a link");
    }
    // A folder takes a new file only when it may also be entered.
    accessSync(folder, constants.W_OK);
    accessSync(folder, constants.X_OK);
  } catch (error) {
    throw new Error(`${known}: The known problems cannot be written there.`, {
      cause: error,
    });
  }
};

/** Throws when the known problems of one of the recordings cannot be read, or not be written when `isAccepting`. */
export const checkKnownProblems = (
  files: string[],
  isAccepting: boolean
): void => {
  for (const known of files.map(knownFile)) {
    if (existsSync(known)) {
      checkKnown(known);
    }
    if (isAccepting) {
      checkWritable(known);
    }
  }
};

/** Throws when axe is not installed in the project. `find` looks from there. */
export const checkAxe = (find: (name: string) => string): void => {
  try {
    find(AXE);
  } catch (error) {
    throw new Error(
      `${AXE} is not installed here. Run: npm install -D ${AXE}`,
      { cause: error }
    );
  }
};

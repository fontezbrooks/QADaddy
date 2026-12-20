// Notes which recordings a build played, for the step of a pipeline that collects the results afterwards.

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";

const LAST_RUN = "qadaddy-last-run.json";
const BUILD = /^[\w.-]{1,64}$/u;
const KEY_LENGTH = 8;

/** A short name for a set of recordings, so that two builds with the same set are easy to compare. */
const keyOf = (files: string[]): string =>
  createHash("md5")
    .update(files.toSorted().join("\n"))
    .digest("hex")
    .slice(0, KEY_LENGTH);

/** Writes the note for this build. */
export const noteRun = (build: string, files: string[]): void => {
  if (!BUILD.test(build)) {
    throw new Error(
      "BUILD_NUMBER can have letters, digits, dots, dashes and underscores only, and no more than 64 of them."
    );
  }
  const note = { build, key: keyOf(files), recordings: files };
  writeFileSync(LAST_RUN, `${JSON.stringify(note, null, 2)}\n`);
};

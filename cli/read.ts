// The files of recordings that the command reads, and the lines that it says on stderr.

import { readFileSync } from "node:fs";

import { cookieNote } from "../extension/lib/codegen.ts";
import { signInNote } from "../extension/lib/plan.ts";
import { chainOf, fromHar } from "../extension/lib/recording.ts";
import type { Recording } from "../extension/lib/types.ts";
import { codeOf, messageOf } from "./errors.ts";

const FILE_ERRORS: Record<string, string> = {
  ENOENT: "There is no such file.",
  EISDIR: "This is a folder, not a file.",
  EACCES: "This file may not be read.",
};

/** What `make` gives for the recording in a file. Throws an Error that names the file. */
export const fromFile = <Made>(
  file: string,
  make: (recording: Recording) => Made
): Made => {
  try {
    // TextDecoder drops a byte order mark, as the panel does.
    return make(fromHar(new TextDecoder().decode(readFileSync(file))));
  } catch (error) {
    throw new Error(
      `${file}: ${FILE_ERRORS[codeOf(error)] ?? messageOf(error)}`,
      { cause: error }
    );
  }
};

/** Says lines on stderr. A recorded name or the name of a file starts no line of its own. */
export const sayLines = (lines: string[]): void => {
  for (const line of lines) {
    console.error(
      `qadaddy: ${line.replaceAll(/[\p{Cc}\u2028\u2029]+/gu, " ")}`
    );
  }
};

/**
 * Says on stderr which step signs in, in the words of the panel. With `hasCookieNote`, also the panel's note on the cookie that the
 * browser had, for a recording whose script sends it.
 */
export const saySignIn = (
  file: string,
  recording: Recording,
  { hasCookieNote }: { hasCookieNote: boolean }
): void => {
  const { steps, activeLinks } = chainOf(recording);
  const notes = [
    signInNote(steps, activeLinks, recording.isCleaned),
    hasCookieNote ? cookieNote(steps) : "",
  ];
  sayLines(
    notes.filter((note) => note !== "").map((note) => `${file}: ${note}`)
  );
};

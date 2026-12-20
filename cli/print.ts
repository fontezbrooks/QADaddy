// The formats of `qadaddy generate` that are no script: the file of mocks and the description of the API. The file goes to stdout, and what is
// not in it to stderr.

import { chainOf, mocksOf, openApiOf } from "../extension/lib/recording.ts";
import { fromFile, sayLines } from "./read.ts";

/** Prints the file of mocks of a recording, and names on stderr what is not in it. */
export const printMocks = (file: string): void => {
  const { text, count, leftOut } = fromFile(file, mocksOf);
  sayLines(leftOut.map((call) => `${file}: Not in the mocks: ${call}`));
  if (count === 0) {
    throw new Error(
      `${file}: No mocks: there is no call with an answer that Playwright can give.`
    );
  }
  process.stdout.write(text);
};

/** Prints the draft of an OpenAPI description of the API in all of `files`. What is said of it belongs to all of them, so it names no file. */
export const printOpenApi = (files: string[]): void => {
  const read = files.map((file) =>
    fromFile(file, (recording) => ({
      file,
      recording,
      isEmpty: chainOf(recording).steps.length === 0,
    }))
  );
  const { text, count, notes } = openApiOf(
    read.map(({ recording }) => recording)
  );
  sayLines(notes);
  if (count === 0) {
    throw new Error("No OpenAPI file: there is no call that it can describe.");
  }
  sayLines(
    read
      .filter(({ isEmpty }) => isEmpty)
      .map(({ file }) => `${file}: There is no call in it.`)
  );
  process.stdout.write(text);
};

// Reading what the spec files did not make: the answers of the site, and what a program printed. Checked, not cast.

import { get, listOf, endOf, recordOf } from "../../extension/test/helpers.ts";

/** A record of the site: an asset, a room, an invite or a key. Its other fields are looked at where a test needs them. */
export interface Item {
  id: string;
  [field: string]: unknown;
}

export const itemOf = (value: unknown): Item => {
  const id = get(value, "id");
  if (typeof id !== "string") {
    throw new TypeError(
      `Expected a record with an id, got ${JSON.stringify(value)}.`
    );
  }
  return { ...recordOf(value, "a record"), id };
};

export const itemsOf = (value: unknown): Item[] =>
  listOf(value, "the records").map(itemOf);

/** A program that has ended: its exit code and what it printed. */
export interface Ran {
  code: unknown;
  stdout: string;
  stderr: string;
}

/** Waits for a program that execFile() started. One that fails is no error here: its code and its output are in the result. */
export const ranOf = async (
  running: Promise<{ stdout: string; stderr: string }>
): Promise<Ran> => {
  const ended = await endOf(running);
  return {
    code: get(ended, "code"),
    stdout: String(get(ended, "stdout")),
    stderr: String(get(ended, "stderr")),
  };
};

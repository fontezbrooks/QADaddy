// What the tests of the description of an API share: it is written from hand-made calls, and read again as a tool reads it.

import { openApiOf } from "../lib/recording.ts";
import type { Entry, Recording } from "../lib/types.ts";
import { get, harEntry, listOf, parse, recordOf } from "./helpers.ts";
import type { EntryMore } from "./helpers.ts";
import { API, recordingOf } from "./redact-shared.ts";

// What the network adds to a request. With it, a missing Cookie header says that there was no cookie.
export const FROM_NETWORK = { "accept-encoding": "gzip, br" };

export const read = (path: string, more: EntryMore = {}): Entry =>
  harEntry({ url: `${API}${path}`, ...more });
/** A list of calls, each a second after the one before it. */
export const inOrder = (...entries: Entry[]): Entry[] =>
  entries.map((entry, second) => ({
    ...entry,
    startedDateTime: new Date(
      Date.UTC(2026, 11, 14, 18, 0, second)
    ).toISOString(),
  }));

/** The file of some recordings, as text and parsed. */
export const draftOf = (
  recordings: Entry[][],
  more: Partial<Recording> = {}
) => {
  const made = openApiOf(
    recordings.map((entries) => ({ ...recordingOf(entries), ...more }))
  );
  return { ...made, file: parse(made.text) };
};
/** The file of one recording of `entries`, one a second. */
export const draft = (...entries: Entry[]) => draftOf([inOrder(...entries)]);

export const pathsIn = (file: unknown): string[] =>
  Object.keys(recordOf(get(file, "paths"), "the paths"));
/** A part of an operation: in(file, "get", "/rooms", "responses", "200"). */
export const inCall = (
  file: unknown,
  method: string,
  path: string,
  ...more: (string | number)[]
): unknown => get(file, "paths", path, method, ...more);
/** The parameters of an operation, as "in name" with a "?" behind those that are not required. */
export const parametersOf = (
  file: unknown,
  method: string,
  path: string
): string[] =>
  listOf(inCall(file, method, path, "parameters") ?? [], "parameters").map(
    (one) =>
      `${String(get(one, "in"))} ${String(get(one, "name"))}${get(one, "required") === true ? "" : "?"}`
  );
/** The links of an answer, as [operationId, parameters]. */
export const linksOf = (
  file: unknown,
  method: string,
  path: string,
  status = 200
): [unknown, unknown][] =>
  Object.values(
    recordOf(
      inCall(file, method, path, "responses", String(status), "links") ?? {},
      "the links"
    )
  ).map((link) => [get(link, "operationId"), get(link, "parameters")]);

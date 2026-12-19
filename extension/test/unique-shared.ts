// What the tests of the endings share: a recording in which typed values stand in each kind of place, and its scripts.

import { addEvents } from "../lib/actions.ts";
import { GENERATORS, chainOf } from "../lib/recording.ts";
import { findTypedValues } from "../lib/typed-values.ts";
import type { Entry, TypedValue } from "../lib/types.ts";
import { API, fill } from "./action-events.ts";
import { harEntry } from "./helpers.ts";
import type { EntryMore } from "./helpers.ts";

export type Language = keyof typeof GENERATORS;
export const LANGUAGES = ["typescript", "bash", "playwright"] as const;

export const UUID = "11111111-1111-4111-8111-111111111111";
export const NAME = "Board room";
const HOME = "$".concat("{HOME}");
export const NOTE = `Söhne's "big" room\n$(id) \`x\` ${HOME} !! \\ 会議室`;
export const SLUG = "board-room";
export const MAIL = "jane@example.com";
export const TAGGED = "jane+work@example.com";

/** A call to the API that was sent at this second. */
export const call = (
  second: number,
  method: string,
  path: string,
  more: EntryMore = {}
): Entry => harEntry({ method, url: `${API}${path}`, second, ...more });
/** What was typed, one field for each value, all before second 1. */
export const typing = (...values: string[]): unknown[] =>
  values.map((value, index) => fill(index / 100, `Field ${index}`, value));

const BOUNDARY = "----X";
const multipart = (fields: Record<string, string>): string =>
  [
    ...Object.entries(fields).map(
      ([name, value]) =>
        `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`
    ),
    `--${BOUNDARY}--\r\n`,
  ].join("");

/** Typed values in each kind of place: JSON, a form, a multipart body, the query and the path, whole and in a longer text. */
export const EVERYWHERE: Entry[] = [
  call(1, "GET", `/free?name=${encodeURIComponent(NAME)}&size=4`),
  call(2, "POST", "/rooms", {
    body: {
      name: NAME,
      seats: 12,
      more: { note: NOTE, tags: ["by the page", NAME] },
      slug: SLUG,
      owner: MAIL,
      copy: TAGGED,
    },
    response: { id: UUID, name: NAME },
  }),
  call(3, "POST", "/log", {
    body: `room=Board+room&to=${encodeURIComponent(MAIL)}&x=1`,
    type: "application/x-www-form-urlencoded",
  }),
  call(4, "POST", "/upload", {
    body: multipart({ room: NAME, note: "by the page" }),
    type: `multipart/form-data; boundary=${BOUNDARY}`,
  }),
  call(5, "GET", `/rooms/${encodeURIComponent(NAME)}/seats?room=${UUID}`),
  call(
    6,
    "GET",
    `/rooms?filter=${encodeURIComponent(`name eq '${NAME}' or owner eq '${MAIL}'`)}`
  ),
  call(7, "POST", "/graphql", {
    body: { query: `mutation { open(name: "${NAME}") { id } }` },
  }),
  call(8, "DELETE", `/rooms/${UUID}`),
];
export const TYPED = [NAME, NOTE, SLUG, MAIL, TAGGED];

/** The typed values of the calls, with these ones ticked. */
export const typedOf = (
  entries: Entry[],
  events: unknown[],
  uniqueValues: string[]
): TypedValue[] =>
  findTypedValues(
    { actions: addEvents([], events), uniqueValues },
    chainOf({ entries, origins: [], untickedLinks: [] })
  );
/** The script of the calls in which the ticked values get an ending. */
export const scriptOf = (
  language: Language,
  entries: Entry[],
  events: unknown[] = [],
  uniqueValues: string[] = [],
  options: { redact?: boolean } = {}
): string => {
  const { steps, activeLinks } = chainOf({
    entries,
    origins: [],
    untickedLinks: [],
  });
  return GENERATORS[language](steps, activeLinks, {
    ...options,
    typed: typedOf(entries, events, uniqueValues),
  });
};

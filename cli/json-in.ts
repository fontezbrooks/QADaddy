// Pure: the JSON that stands in a text, also where the text as a whole is none: lines of it, a part of a sentence, an answer that was cut off, a
// text inside of other JSON. Names say there what is a secret, as in any JSON.

import { leaves, parseJson } from "../extension/lib/correlate.ts";

// A text, the rest of one that does not end, or a sign that says where a value begins or ends.
const TOKEN = /"(?:[^"\\]|\\.)*"|"[^]*$|[{}[\],]/gu;
const CLOSERS = new Map([
  ["{", "}"],
  ["[", "]"],
]);
const OPENER = /[[{]/u;
// JSON in a text in JSON in a text.
const MAX_DEPTH = 5;

/** `text` with the ends that are missing, or up to the last value that is whole. */
const closed = (text: string): string | undefined => {
  let open = "";
  let last = { end: 0, open: "" };
  for (const { 0: token, index } of text.matchAll(TOKEN)) {
    const closer = CLOSERS.get(token);
    if (closer !== undefined) {
      open = `${closer}${open}`;
      last = { end: index + 1, open };
    } else if (token === "}" || token === "]") {
      open = open.slice(1);
      last = { end: index + 1, open };
    } else if (token === ",") {
      last = { end: index, open };
    }
  }
  return [`${text}"${open}`, `${text.slice(0, last.end)}${last.open}`].find(
    (candidate) => parseJson(candidate) !== undefined
  );
};

const firstIn = (text: string): string | undefined => {
  const start = text.search(OPENER);
  if (start === -1) {
    return undefined;
  }
  const rest = text.slice(start);
  return parseJson(rest) === undefined ? closed(rest) : rest;
};

export const jsonIn = (text: string, depth = 0): string[] => {
  if (depth === MAX_DEPTH) {
    return [];
  }
  const whole = firstIn(text);
  const lines =
    whole === undefined
      ? text.split("\n").flatMap((line) => firstIn(line) ?? [])
      : [];
  const found = whole ?? `[${lines.join(",")}]`;
  const inside = leaves(parseJson(found)).flatMap(({ value }) =>
    typeof value === "string" && OPENER.test(value)
      ? jsonIn(value, depth + 1)
      : []
  );
  return [found, ...inside];
};

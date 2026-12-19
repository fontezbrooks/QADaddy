// Pure: makes an answer short enough to paste. What differs from the recording stays, and what is left out is said at its place.

import type { Json } from "../extension/lib/types.ts";
import { ANY } from "./differences.ts";
import type { FieldPath } from "./differences.ts";

/** How much of each list, object and text is kept. */
interface Level {
  items: number;
  fields: number;
  signs: number;
}
// From all of it to next to nothing. The first one that fits is taken.
const LEVELS: Level[] = [
  { items: Infinity, fields: Infinity, signs: Infinity },
  { items: 20, fields: 60, signs: 1000 },
  { items: 5, fields: 40, signs: 400 },
  { items: 3, fields: 25, signs: 200 },
  { items: 2, fields: 15, signs: 100 },
  { items: 1, fields: 10, signs: 80 },
  { items: 1, fields: 4, signs: 40 },
];
const MORE = "…";
// How much of a shortened text stands before the place that differs.
const BEFORE = 0.3;

const count = (number: number): string => number.toLocaleString("en-US");

export const clip = (text: string, signs: number): string =>
  text.length <= signs
    ? text
    : `${text.slice(0, signs)}${MORE} (${count(text.length - signs)} more characters)`;

const isAt = (value: Json | undefined, path: FieldPath): boolean => {
  const [name, ...rest] = path;
  if (name === undefined) {
    return value !== undefined;
  }
  if (Array.isArray(value)) {
    return name === ANY && value.some((item) => isAt(item, rest));
  }
  return (
    typeof value === "object" &&
    value !== null &&
    Object.hasOwn(value, name) &&
    isAt(value[name], rest)
  );
};

const restOf = (keep: FieldPath[], name: string): FieldPath[] =>
  keep.flatMap(([first, ...rest]) => (first === name ? [rest] : []));

const cut = (value: Json, keep: FieldPath[], level: Level): Json => {
  if (typeof value === "string") {
    return clip(value, level.signs);
  }
  if (Array.isArray(value)) {
    const below = restOf(keep, ANY);
    // The first items, and for each place that differs the first item that has it.
    const places = new Set(
      below.map((path) => value.findIndex((item) => isAt(item, path)))
    );
    const kept = value
      .map((item, index) => ({ item, index }))
      .filter(({ index }) => index < level.items || places.has(index));
    const missing = value.length - kept.length;
    return [
      ...kept.map(({ item }) => cut(item, below, level)),
      ...(missing === 0 ? [] : [`${MORE} ${count(missing)} more items`]),
    ];
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }
  const entries = Object.entries(value);
  const kept = entries.filter(
    ([name], index) => index < level.fields || restOf(keep, name).length > 0
  );
  const missing = entries.length - kept.length;
  return Object.fromEntries([
    ...kept.map(([name, item]): [string, Json] => [
      clip(name, level.signs),
      cut(item, restOf(keep, name), level),
    ]),
    ...(missing === 0 ? [] : [[MORE, `${count(missing)} more fields`]]),
  ]);
};

/** `text` in at most about `limit` signs: a piece of it around the sign `at`. */
export const shortenText = (text: string, limit: number, at = 0): string => {
  if (text.length <= limit) {
    return text;
  }
  const start = Math.max(
    0,
    Math.min(Math.floor(at - limit * BEFORE), text.length - limit)
  );
  const end = start + limit;
  return [
    ...(start === 0 ? [] : [`${MORE} (${count(start)} characters before)`]),
    text.slice(start, end),
    ...(end >= text.length
      ? []
      : [`${MORE} (${count(text.length - end)} more characters)`]),
  ].join("\n");
};

/** `value` as indented JSON in at most about `limit` signs. The places at `keep` stay in it. */
export const shortenJson = (
  value: Json,
  limit: number,
  keep: FieldPath[] = []
): string => {
  let text = "";
  for (const level of LEVELS) {
    text = JSON.stringify(cut(value, keep, level), null, 2);
    if (text.length <= limit) {
      return text;
    }
  }
  return shortenText(text, limit);
};

/** Where two texts begin to differ. */
export const firstDifference = (text: string, other: string): number => {
  const length = Math.min(text.length, other.length);
  let at = 0;
  while (at < length && text[at] === other[at]) {
    at += 1;
  }
  return at;
};

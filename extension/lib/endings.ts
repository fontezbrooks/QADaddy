// Pure: where the ending that is new in each run goes in a text. typed-values.ts finds the texts with it, and plan-fields.ts puts the ending there.

import type { Ended, Inside } from "./types.ts";

/** One address and nothing else. */
export const EMAIL_ADDRESS = /^[^\s@,;<>"()]+@[^\s@,;<>"()]+\.[^\s@,;<>"()]+$/u;
// A shorter value can be any word of a longer text.
const MIN_WORD = 4;

const quoted = (value: string): string =>
  value.replaceAll(/[.*+?^${}()|[\]\\/]/gu, "\\$&");
// In a JSON text that is itself a text, the value has its quotes and line ends escaped.
const formsOf = (value: string): string[] => [
  ...new Set([value, JSON.stringify(value).slice(1, -1)]),
];
const patternOf = ({ value, inside }: Ended): string => {
  const forms = `(?:${formsOf(value).map(quoted).join("|")})`;
  return inside === "quotes"
    ? `(?<=["'])${forms}(?=\\\\*["'])`
    : `(?<![\\p{L}\\p{N}_@/\\-])(?<![\\p{L}\\p{N}]\\.)${forms}(?![\\p{L}\\p{N}_@/\\-])(?!\\.[\\p{L}\\p{N}])`;
};

/** Says of a longer text whether the value stands in it in that way. Make it once for a value: the panel asks it of every text. */
export const finderOf = (
  value: string
): ((text: string, inside: Inside) => boolean) => {
  const forms = formsOf(value);
  return (text, inside) =>
    (inside === "quotes" || value.length >= MIN_WORD) &&
    // the pattern costs much more than this look, and most texts do not hold the value at all
    forms.some((form) => text.includes(form)) &&
    new RegExp(patternOf({ value, inside }), "u").test(text);
};

/**
 * Where the ending goes in a value, and what stands before it. In an address it goes before the "@", with a plus sign: so the address
 * stays valid, and most mail servers bring it to the same mailbox. A value like "board-room" gets a hyphen, because it can be a part of a link.
 */
const spotOf = (value: string): { at: number; glue: string } => {
  if (EMAIL_ADDRESS.test(value)) {
    const at = value.indexOf("@");
    return { at, glue: value.slice(0, at).includes("+") ? "-" : "+" };
  }
  if (/\s$/u.test(value)) {
    return { at: value.length, glue: "" };
  }
  const isSlug = /^[^\s\p{Lu}]*[\p{L}\p{N}]$/u.test(value);
  return { at: value.length, glue: isSlug ? "-" : " " };
};

/** `text` in pieces: between each two of them goes the ending. `values` are those that typed-values.ts found in it. */
export const piecesAround = (text: string, values: Ended[]): string[] => {
  const pattern = values
    // the longest first, so that "Boardroom North" is not taken for "Boardroom"
    .toSorted((a, b) => b.value.length - a.value.length)
    .map(patternOf)
    .join("|");
  const found = values.some(({ inside }) => inside === undefined)
    ? [{ index: 0, value: text }]
    : [...text.matchAll(new RegExp(pattern, "gu"))].map(
        ({ index, 0: value }) => ({ index, value })
      );
  const spots = found.map(({ index, value }) => {
    const { at, glue } = spotOf(value);
    return { end: index + at, glue };
  });
  const startOf = (index: number): number => spots[index - 1]?.end ?? 0;
  return [
    ...spots.map(
      ({ end, glue }, index) => `${text.slice(startOf(index), end)}${glue}`
    ),
    text.slice(startOf(spots.length)),
  ];
};

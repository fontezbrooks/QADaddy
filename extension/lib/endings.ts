// Pure: where the ending that is new in each run goes in a text. typed-values.ts finds the texts with it, and plan-fields.ts puts the ending there.

import type { Ended, EndedText, Inside } from "./types.ts";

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

/** `text` with the places where the ending goes. `values` are those that typed-values.ts found in it. */
export const withEnding = (text: string, values: Ended[]): EndedText => {
  // the longest first, so that "Boardroom North" is not taken for "Boardroom"
  const longest = values.toSorted((a, b) => b.value.length - a.value.length);
  const whole = values.find(({ inside }) => inside === undefined);
  const found = whole
    ? [{ index: 0, written: text, value: whole.value }]
    : [
        ...text.matchAll(new RegExp(longest.map(patternOf).join("|"), "gu")),
      ].flatMap(({ index, 0: written }) =>
        longest
          .filter(({ value }) => formsOf(value).includes(written))
          .slice(0, 1)
          .map(({ value }) => ({ index, written, value }))
      );
  const spots = found.map(({ index, written, value }) => {
    const { at, glue } = spotOf(written);
    return { end: index + at, glue, value };
  });
  const startOf = (index: number): number => spots[index - 1]?.end ?? 0;
  return [
    ...spots.flatMap(({ end, glue, value }, index): EndedText => [
      `${text.slice(startOf(index), end)}${glue}`,
      { isEnding: true, value },
    ]),
    text.slice(startOf(spots.length)),
  ];
};

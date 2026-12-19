// Pure: how bash.ts and clean-up-bash.ts write a text, a path in an answer and the name of a variable into a bash script.

import type { JsonPath, Ref } from "./types.ts";

const JQ_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/u;

export const shellQuote = (text: string): string =>
  `'${text.replaceAll("'", "'\\''")}'`;
// A plain word, such as GET, stays as it is.
export const shellWord = (text: string): string =>
  /^[\w-]+$/u.test(text) ? text : shellQuote(text);
export const escapeDoubleQuoted = (text: string): string =>
  text.replaceAll(/[\\"$`]/gu, "\\$&");

// ponytail: names come from the JSON path, so "a-b" and "a_b" under one parent would collide.
const answerVar = (ref: Ref): string =>
  `R${ref.step + 1}_${ref.path
    .join("_")
    .toUpperCase()
    .replaceAll(/[^A-Z0-9]+/gu, "_")}`;
/** The variable with a linked value. */
export const bashVar = (ref: Ref): string =>
  ref.kept === undefined ? answerVar(ref) : `KEPT_${ref.kept.number}`;
/** A linked value, percent-encoded. A kept one was encoded when it was kept, so that nothing can fail when the clean-up sends it. */
export const encodedVar = (ref: Ref): string =>
  ref.kept === undefined
    ? `$(urlencode "\${${bashVar(ref)}}")`
    : `\${${bashVar(ref)}_URL}`;

export const jqPath = (path: JsonPath): string => {
  const text = path
    .map((key) =>
      typeof key === "string" && JQ_IDENTIFIER.test(key)
        ? `.${key}`
        : `[${JSON.stringify(key)}]`
    )
    .join("");
  return text.startsWith(".") ? text : `.${text}`;
};

// Pure: the values under a secret name in the JSON that stands in a text, also where it is no valid JSON: cut off, in the middle of a sentence,
// several pieces, names without quotes, a text inside of other JSON. So nothing is parsed or repaired as a whole. The signs are walked once, and
// each value is kept with the names around it.

import { parseJson } from "../extension/lib/correlate.ts";
import { isAnswerSecretName } from "../extension/lib/redact-text.ts";
import type { Json } from "../extension/lib/types.ts";

/** A value and the secret names around it, the outermost first. */
interface Named {
  names: string[];
  value: string | number;
}

// PHP writes a list as array('a' => 1), and prints it as Array ( [a] => 1 ).
const HAS_OPENER = /[[{]|\barray\s*\(/iu;
// JSON in a text in JSON in a text.
const MAX_DEPTH = 5;
// As many names as a rule of redact.ts needs to see.
const MAX_NAMES = 5;

const withName = (names: string[], name: string): string[] =>
  isAnswerSecretName(name) ? [...names, name].slice(-MAX_NAMES) : names;

const valueOf = (sign: string): string | number => {
  const quote = /^["']/u.exec(sign)?.[0];
  if (quote === undefined) {
    const json = parseJson(sign);
    return typeof json === "number" ? json : sign;
  }
  const inside = sign.slice(1, /^.+["']$/u.test(sign) ? -1 : undefined);
  const text = parseJson(`"${inside}"`);
  return typeof text === "string" ? text : inside;
};

// The signs of the JSON in `text`, one after the other, also when Ruby or PHP wrote it, with "=>" for ":". Between two pieces of JSON all is left out.
const signsIn = function* signsIn(text: string): Generator<string> {
  // A text in quotes, which may miss its end, a name in a list that PHP prints, a sign, or a word without quotes.
  const signs =
    /"(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'(?=\s*[,:}\])])|\[[\w-]+\](?=\s*=>)|\barray\s*\(|=>|[{}[\],:]|(?:(?!=>)[^\s"{}[\],:])+/giu;
  const opener = new RegExp(HAS_OPENER, "giu");
  let depth = 0;
  while (true) {
    if (depth === 0) {
      opener.lastIndex = signs.lastIndex;
      const next = opener.exec(text);
      if (next === null) {
        return;
      }
      signs.lastIndex = next.index;
    }
    const sign = signs.exec(text)?.[0];
    if (sign === undefined) {
      return;
    }
    const name = /^\[(?<name>.+)\]$/u.exec(sign)?.[1];
    const json = /^array\s*\($/iu.test(sign) ? "[" : sign;
    if (json === "{" || json === "[") {
      depth += 1;
    } else if (json === "}" || json === "]") {
      depth -= 1;
    }
    yield name ?? (json === "=>" ? ":" : json);
  }
};

const namedIn = (text: string, around: string[], level: number): Named[] => {
  const found: Named[] = [];
  const outer: string[][] = [];
  let names = around;
  // The name in front of a value, and a value that is a name when ":" follows.
  let name = "";
  let held: string | undefined;
  const take = (): void => {
    if (held === undefined) {
      return;
    }
    const value = valueOf(held);
    const all = withName(names, name);
    if (all.length > 0) {
      found.push({ names: all, value });
    }
    if (
      typeof value === "string" &&
      HAS_OPENER.test(value) &&
      level < MAX_DEPTH
    ) {
      found.push(...namedIn(value, all, level + 1));
    }
    held = undefined;
  };
  for (const sign of signsIn(text)) {
    if (sign === ":") {
      name = held === undefined ? name : String(valueOf(held));
      held = undefined;
      continue;
    }
    take();
    if (sign === "{" || sign === "[") {
      outer.push(names);
      names = withName(names, name);
      name = "";
    } else if (sign === "}" || sign === "]") {
      names = outer.pop() ?? around;
      name = "";
    } else if (sign === ",") {
      name = "";
    } else {
      held = sign;
    }
  }
  take();
  return found;
};

const wrapped = ({ names, value }: Named): Json => {
  let json: Json = value;
  for (const name of names.toReversed()) {
    json = { [name]: json };
  }
  return json;
};

/** The values under a secret name in `text`, as JSON that has nothing else. */
export const secretJsonIn = (text: string): string =>
  JSON.stringify(namedIn(text, [], 0).map(wrapped));

// Takes the secrets out of what goes into the file for an AI tool (failure.ts). It walks an answer as redact.ts does for a recording that is
// saved, with the same rules for names, and is stricter: nobody has seen the answer of this run, and no script needs its values. So a secret is
// also found in base64, when it is short, and when it has an ordinary name but is long and random.

import { isIdName } from "../extension/lib/fields.ts";
import { PIECE, UUID, isRandom } from "../extension/lib/headers.ts";
import {
  ANSWER,
  DIGITS,
  cleanText,
  standInFor,
} from "../extension/lib/redact-text.ts";
import type { Visit } from "../extension/lib/redact-text.ts";
import { cleanEntry, keyOf, secretsOf } from "../extension/lib/redact.ts";
import type { SavedEntry } from "../extension/lib/types.ts";
import { layersOf } from "./decoded.ts";
import type { Layer } from "./decoded.ts";

export interface Hider {
  /** A recorded or a live entry without its secrets. */
  entry: (entry: SavedEntry) => SavedEntry;
  /** The name of a field. An ordinary word stays, also when it is somebody's password: a gap in a known text would tell it. */
  name: (text: string) => string;
  /** A text of this tool with names in it, such as a command: only what is known as a secret is taken out. */
  known: (text: string) => string;
  /** Any text from outside, such as an error message. */
  text: (text: string) => string;
  /** The code of a step: only what is in quotes and in comments can hold a secret. */
  code: (text: string) => string;
}

const VARIABLE = /^QADADDY_/u;
const BASE_URL = /^BASE_URL(?:_\d+)?$/u;
const LOCAL_HOST = /^(?:localhost|127\.[\d.]+|\[::1\])$/u;
// "1" and "on" are in every text, and say nothing about a variable.
const MIN_SECRET = 3;
// As short as this, a value is looked for as a word of its own: "cat" is no secret in "concatenate".
const MIN_ANYWHERE = 8;
const MIN_BASE64 = 6;
// What a field such as "tokenType" or "session" often holds: an ordinary word.
const PLAIN_WORD = /^[\p{L}\s_.:-]{1,15}$/u;
const VALUE_WORD = /^(?:true|false|null|undefined)$/u;
const WORD_SIGN = /[\p{L}\p{N}_]/u;
// "=" stands only at the end of base64. In front of it, it is the one of "name=value".
const BASE64_SIGN = /[\w+/-]/u;
const BASE64_END = /[\w+/=-]/u;
const WHOLE_UUID = new RegExp(`^${UUID.source}$`, "iu");
const HEX = /^[0-9a-f]+$/iu;
const JWT = /^eyJ[\w-]+\.[\w.-]*$/u;
// What redact.ts wrote into a recording that was saved.
const STAND_IN = /^(?:qadaddy[-~:]redacted-\d+=?|\(redacted \d+\))$/u;
// A segment of a path: a word, words, or a number.
const PLAIN_SEGMENT = /^(?:[A-Za-z]?[a-z]*(?:[_.-][a-z]+)*|v?\d+)$/u;

interface Known {
  number: number;
  standIn: string;
}
/** A way to write a secret. `isPlain`: it is an ordinary word too. */
interface Form {
  form: string;
  standIn: string;
  isPlain: boolean;
  isAnywhere: boolean;
  isBase64: boolean;
}
interface Range {
  start: number;
  end: number;
  standIn: string;
}

const kindOf = (value: string): string => {
  if (JWT.test(value)) {
    return "jwt";
  }
  if (WHOLE_UUID.test(value)) {
    return "uuid";
  }
  if (DIGITS.test(value)) {
    return "digits";
  }
  return HEX.test(value) && value.length >= MIN_ANYWHERE ? "hex" : "text";
};

/** What of the base64 of a longer text is the same whatever stands around `value` there: it can begin at three places. */
const base64Cores = (value: string): string[] => {
  const bytes = Buffer.from(value);
  return [0, 1, 2].map((before) => {
    const text = Buffer.concat([Buffer.alloc(before), bytes])
      .toString("base64")
      .replace(/[=]+$/u, "");
    const isCut = (before + bytes.length) % 3 !== 0;
    return text.slice(before === 0 ? 0 : before + 1, isCut ? -1 : text.length);
  });
};

/** Base64 as it is, and as it is written in an address. */
const bothAlphabets = (text: string): string[] => [
  text,
  text.replaceAll("+", "-").replaceAll("/", "_"),
];

const formsOf = (value: string, standIn: string): Form[] => {
  const isPlain = PLAIN_WORD.test(value);
  const about = { standIn, isPlain };
  const isAnywhere = value.length >= MIN_ANYWHERE;
  const raw = [value, value.replaceAll(" ", "+"), value.trim()];
  const whole = Buffer.from(value).toString("base64");
  return [
    ...[...new Set(raw)].map((form) => ({
      ...about,
      form,
      isAnywhere,
      isBase64: false,
    })),
    ...bothAlphabets(whole.replace(/[=]+$/u, "")).map((form) => ({
      ...about,
      form,
      isAnywhere: false,
      isBase64: true,
    })),
    ...base64Cores(value)
      .filter((core) => core.length >= MIN_BASE64)
      .flatMap(bothAlphabets)
      .map((form) => ({ ...about, form, isAnywhere: true, isBase64: true })),
  ].filter(({ form }) => form.length >= MIN_SECRET);
};

const isWord = (text: string, at: number, length: number): boolean =>
  !WORD_SIGN.test(text.charAt(at - 1)) &&
  !WORD_SIGN.test(text.charAt(at + length));

// What stands next to a secret in base64 holds its first and its last sign.
const widenBase64 = (text: string, range: Range): Range => {
  let { start, end } = range;
  while (start > 0 && BASE64_SIGN.test(text.charAt(start - 1))) {
    start -= 1;
  }
  while (end < text.length && BASE64_END.test(text.charAt(end))) {
    end += 1;
  }
  return { ...range, start, end };
};

/** Finds the ways to write a secret in a text. Looked up by their first signs and their length, so that thousands cost no more than one. */
const makeIndex = (): {
  add: (forms: Form[]) => void;
  rangesIn: (text: string, isName: boolean) => Range[];
} => {
  const byText = new Map<string, Form>();
  const lengths = new Map<string, number[]>();
  const formAt = (
    text: string,
    at: number,
    isName: boolean
  ): Form | undefined => {
    for (const length of lengths.get(text.slice(at, at + MIN_SECRET)) ?? []) {
      const form = byText.get(text.slice(at, at + length));
      if (
        form !== undefined &&
        !(isName && form.isPlain) &&
        (form.isAnywhere || isWord(text, at, length))
      ) {
        return form;
      }
    }
    return undefined;
  };
  return {
    add: (forms) => {
      for (const form of forms) {
        const before = byText.get(form.form);
        byText.set(form.form, {
          ...form,
          ...before,
          isAnywhere: form.isAnywhere || before?.isAnywhere === true,
        });
        const key = form.form.slice(0, MIN_SECRET);
        const all = new Set([...(lengths.get(key) ?? []), form.form.length]);
        // the longest first
        lengths.set(
          key,
          [...all].toSorted((a, b) => b - a)
        );
      }
    },
    rangesIn: (text, isName) => {
      const ranges: Range[] = [];
      for (let at = 0; at + MIN_SECRET <= text.length; at += 1) {
        const found = formAt(text, at, isName);
        if (found !== undefined) {
          const { form, standIn, isBase64 } = found;
          const exact = { start: at, end: at + form.length, standIn };
          const range = isBase64 ? widenBase64(text, exact) : exact;
          ranges.push(range);
          at = range.end - 1;
        }
      }
      return ranges;
    },
  };
};

/** The parts of `text` that are long and random, whatever they are called. Of a path only such segments. */
const randomParts = (text: string): { start: number; end: number }[] =>
  [...text.matchAll(PIECE)]
    .filter(([piece]) => isRandom(piece))
    .flatMap(({ 0: piece, index }) => {
      const segments = [...piece.matchAll(/[^/=]+/gu)].map((match) => ({
        text: match[0],
        start: index + match.index,
        end: index + match.index + match[0].length,
      }));
      const random = segments.filter((segment) => isRandom(segment.text));
      const isPath = segments.every(
        (segment) =>
          random.includes(segment) ||
          PLAIN_SEGMENT.test(segment.text) ||
          WHOLE_UUID.test(segment.text)
      );
      return isPath && random.length > 0
        ? random
        : [{ start: index, end: index + piece.length }];
    });

const inSource = ({ starts, ends }: Layer, range: Range): Range => ({
  ...range,
  start: starts?.[range.start] ?? range.start,
  end: ends?.[range.end - 1] ?? range.end,
});

/** `text` with a stand-in for each range. Ranges that touch the same signs become one. */
const replaceRanges = (text: string, ranges: Range[]): string => {
  const pieces: string[] = [];
  let done = 0;
  for (const { start, end, standIn } of ranges.toSorted(
    (a, b) => a.start - b.start || b.end - a.end
  )) {
    if (start >= done) {
      pieces.push(text.slice(done, start), standIn);
    }
    done = Math.max(done, end);
  }
  return [...pieces, text.slice(done)].join("");
};

const addressForms = (value: string): [form: string, standIn: string][] => {
  if (!URL.canParse(value)) {
    return [];
  }
  const { origin, host, hostname, password } = new URL(value);
  const hosts = LOCAL_HOST.test(hostname) ? [] : [host, hostname];
  return [
    [value.replace(/\/+$/u, ""), "{BASE_URL}"],
    [origin, "{BASE_URL}"],
    ...hosts.map((name): [string, string] => [name, "{BASE_URL host}"]),
    ...(password === "" ? [] : [password, decodeURIComponent(password)]).map(
      (text): [string, string] => [text, "redacted-password-of-BASE_URL"]
    ),
  ];
};

// "..." and '...' and `...` and // ... in the code of a step.
const QUOTED =
  /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:\$\{(?:"(?:[^"\\\n]|\\.)*"|[^"}])*\}|[^`\\$]|\\.|\$(?!\{))*`|(?:["'`]|\/\/).*/gu;
// The pieces of a template: what it inserts, and the text between. An escaped \${ is text.
const TEMPLATE_PART =
  /\$\{(?:"(?:[^"\\\n]|\\.)*"|[^"}])*\}|(?:[^\\$]|\\.|\$(?!\{))+/gu;

/**
 * What hides the secrets of this run: the values of the QADADDY_ variables in `env`, the secrets of `entries` (the recorded ones and those of
 * now), and what is long and random in them. The same secret has the same stand-in everywhere.
 */
export const makeHider = (
  entries: SavedEntry[],
  env: Record<string, string | undefined>
): Hider => {
  const known = new Map<string | number, Known>();
  const standIns = new Set<string>();
  const index = makeIndex();
  const learn = (value: string | number, name?: string): Known => {
    const key = keyOf(value);
    const before = known.get(key);
    if (before !== undefined) {
      return before;
    }
    const number = known.size + 1;
    const standIn = name ?? `redacted-${number}-${kindOf(String(value))}`;
    known.set(key, { number, standIn });
    standIns.add(standIn);
    return { number, standIn };
  };

  for (const [name, value = ""] of Object.entries(env)) {
    if (VARIABLE.test(name) && value !== "" && !VALUE_WORD.test(value)) {
      index.add(formsOf(value, learn(value, `redacted-${name}`).standIn));
    }
    for (const [form, standIn] of BASE_URL.test(name)
      ? addressForms(value)
      : []) {
      index.add([
        {
          form,
          standIn,
          isPlain: false,
          isAnywhere: form.length >= MIN_ANYWHERE,
          isBase64: false,
        },
      ]);
    }
  }
  for (const [value, { isTyped }] of secretsOf(entries)) {
    const { standIn } = learn(value);
    const text = String(value);
    const isFound =
      !STAND_IN.test(text) &&
      !VALUE_WORD.test(text) &&
      (isTyped || !PLAIN_WORD.test(text));
    if (isFound) {
      index.add(formsOf(text, standIn));
    }
  }

  const standInOfRandom = (value: string): string => {
    const isNew = !known.has(keyOf(value));
    const { standIn } = learn(value);
    if (isNew) {
      index.add(formsOf(value, standIn));
    }
    return standIn;
  };
  const hideIn = (text: string, { isName = false } = {}): string => {
    const layers = layersOf(text);
    const ranges = layers.flatMap((layer) =>
      index.rangesIn(layer.text, isName).map((range) => inSource(layer, range))
    );
    const last = layers.at(-1);
    const random =
      last === undefined || (isName && !isIdName(text))
        ? []
        : randomParts(last.text).map(({ start, end }) => ({
            ...inSource(last, { start, end, standIn: "" }),
            value: last.text.slice(start, end),
          }));
    return replaceRanges(text, [
      ...ranges,
      ...random.map(({ start, end, value }) => ({
        start,
        end,
        standIn:
          ranges.find((range) => range.end > start && range.start < end)
            ?.standIn ?? standInOfRandom(value),
      })),
    ]);
  };

  const hideName = (value: string): string => hideIn(value, { isName: true });
  const secret = (value: string): string =>
    value === "" || STAND_IN.test(value) || standIns.has(value)
      ? value
      : learn(value).standIn;
  const toNumber = (value: number): number =>
    Number(standInFor(value, learn(value).number));
  const isKnownNumber = (value: number): boolean =>
    index
      .rangesIn(String(value), false)
      .some(({ end, start }) => end - start === String(value).length);
  const visit: Visit = {
    secret,
    secretNumber: toNumber,
    cookie: secret,
    known: (value) => hideIn(value),
    name: hideName,
    knownNumber: (value) => (isKnownNumber(value) ? toNumber(value) : value),
  };
  const hideKnown = (text: string): string =>
    replaceRanges(
      text,
      layersOf(text).flatMap((layer) =>
        index.rangesIn(layer.text, true).map((range) => inSource(layer, range))
      )
    );
  // Only what a text holds, also one inside an insertion: a name of the code can be an ordinary word that is a password too.
  const hideInCode = (code: string): string =>
    code.replaceAll(QUOTED, (quoted) =>
      quoted.startsWith("`")
        ? quoted.replaceAll(TEMPLATE_PART, (piece) =>
            piece.startsWith("${") ? hideInCode(piece) : hideKnown(piece)
          )
        : hideKnown(quoted)
    );
  // Once for all, so that what is random is known before the code is cleaned.
  for (const entry of entries) {
    cleanEntry(entry, visit);
  }
  return {
    entry: (entry) => cleanEntry(entry, visit),
    name: hideName,
    known: hideKnown,
    text: (text) => cleanText(hideIn(text), visit, ANSWER),
    code: hideInCode,
  };
};

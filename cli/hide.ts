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
import { secretJsonIn } from "./json-in.ts";
import {
  JWT,
  MIN_ANYWHERE,
  formsOf,
  isPlainWord,
  makeIndex,
  partsOf,
} from "./secret-forms.ts";
import type { Form, Range } from "./secret-forms.ts";

export interface Hider {
  /** A recorded or a live entry without its secrets. */
  entry: (entry: SavedEntry) => SavedEntry;
  /** The name of a field. An ordinary word stays, also when it is somebody's password: a gap in a known text would tell it. */
  name: (text: string) => string;
  /** Names in a text of this tool: only what is known as a secret is taken out, and an ordinary word stays. */
  known: (text: string) => string;
  /** What a person chose, such as the name of a recording: an ordinary word goes too. */
  argument: (text: string) => string;
  /** The finished file. Whatever place was forgotten, no known secret stays, but a number or an ordinary word, which this tool writes too. */
  file: (text: string) => string;
  /** Any text from outside, such as an error message. */
  text: (text: string) => string;
  /** The code of a step. A recorded value can stand anywhere in it: in a text, as a number, as the name of a field. */
  code: (text: string) => string;
}

const VARIABLE = /^QADADDY_/u;
const BASE_URL = /^BASE_URL(?:_\d+)?$/u;
const LOCAL_HOST = /^(?:localhost|127\.[\d.]+|\[::1\])$/u;
const VALUE_WORD = /^(?:true|false|null|undefined)$/u;
const WHOLE_UUID = new RegExp(`^${UUID.source}$`, "iu");
const HEX = /^[0-9a-f]+$/iu;
// What redact.ts wrote into a recording that was saved.
const STAND_IN = /^(?:qadaddy[-~:]redacted-\d+=?|\(redacted \d+\))$/u;
// What can stand around a stand-in: "(redacted-QADADDY_PASSWORD)."
const EDGES = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu;
// A segment of a path: a word, words, or a number.
const PLAIN_SEGMENT = /^(?:[A-Za-z]?[a-z]*(?:[_.-][a-z]+)*|v?\d+)$/u;

interface Known {
  number: number;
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

/** The address of a run says where a person works: itself, its host, and the password in it. */
const addressForms = (value: string): Form[] => {
  if (!URL.canParse(value)) {
    return [];
  }
  const { origin, host, hostname, password } = new URL(value);
  const hosts = LOCAL_HOST.test(hostname) ? [] : [host, hostname];
  const pairs: [form: string, standIn: string][] = [
    [value.replace(/\/+$/u, ""), "{BASE_URL}"],
    [origin, "{BASE_URL}"],
    ...hosts.map((name): [string, string] => [name, "{BASE_URL host}"]),
    ...(password === "" ? [] : [password, decodeURIComponent(password)]).map(
      (text): [string, string] => [text, "redacted-password-of-BASE_URL"]
    ),
  ];
  return pairs.map(([form, standIn]) => ({
    form,
    standIn,
    isPlain: false,
    isAnywhere: form.length >= MIN_ANYWHERE,
    isBase64: false,
  }));
};

// ---------- the code of a step ----------

// The status that a step checks. It is the only number in the code that no recorded body or address brings.
const CHECKED_STATUS = /(?<check>\.toBe\(\d{3}\);)$/mu;
// First a line with sentences of this tool and names of fields, which has no recorded value. Then a text, a template, which can go over several
// lines, and a comment. A text in front of ":" is the name of a field.
const OWN_OR_TEXT =
  /^\s*(?:expect\(|if \().*$|"(?:[^"\\]|\\.)*":?|`(?:\$\{(?:"(?:[^"\\]|\\.)*"|[^"}])*\}|[^`\\$]|\\.|\$(?!\{))*`|\/\/.*/gmu;
const IS_TEXT = /^(?:"[^]*"|\/\/.*)$/u;
// The pieces of a template: what it inserts, and the text between. An escaped \${ is text.
const TEMPLATE_PART =
  /\$\{(?:"(?:[^"\\]|\\.)*"|[^"}])*\}|(?:[^\\$]|\\.|\$(?!\{))+/gu;

/** `code` with each recorded text in it given to `clean`, and no name. */
const cleanTexts = (code: string, clean: (text: string) => string): string =>
  code.replaceAll(OWN_OR_TEXT, (found) => {
    if (found.startsWith("`")) {
      return found.replaceAll(TEMPLATE_PART, (part) =>
        part.startsWith("${") ? part : clean(part)
      );
    }
    return IS_TEXT.test(found) ? clean(found) : found;
  });

// ---------- the secrets of a run ----------

/** The address of a server, and what is asked of it. */
const halvesOf = (url: string): [origin: string, path: string] => {
  const { origin, pathname, search } = new URL(url);
  return [origin, `${pathname}${search}`];
};

/** `entry`, and the JSON in its two bodies as answers: there the names of fields say more, and those around a field count too. */
const readingsOf = (entry: SavedEntry): SavedEntry[] => {
  const { request, response } = entry;
  const bodies = [response.content.text ?? "", request.postData?.text ?? ""];
  const contents = bodies.map((body) => ({
    ...response.content,
    text: secretJsonIn(body),
  }));
  return [
    entry,
    ...contents.map((content) => ({
      ...entry,
      response: { ...response, content },
    })),
  ];
};

/**
 * What hides the secrets of this run: the values of the QADADDY_ variables in `env`, the secrets of `entries` (the recorded ones and those of
 * now), the parts of both, and what is long and random. The same secret has the same stand-in everywhere. All entries are read here, so that a
 * secret is known before the first word of the file is written.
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
    if (!standIns.has(standIn)) {
      standIns.add(standIn);
      // So that no other secret is looked for inside of it.
      index.add([
        {
          form: standIn,
          standIn,
          isPlain: false,
          isAnywhere: true,
          isBase64: false,
        },
      ]);
    }
    return { number, standIn };
  };
  const searchWhole = (value: string | number, name?: string): string => {
    const { standIn } = learn(value, name);
    index.add(formsOf(String(value), standIn));
    return standIn;
  };
  const searchParts = (value: string | number, isVariable = false): void => {
    const { standIn } = learn(value);
    for (const part of partsOf(String(value), isVariable)) {
      if (!part.includes("redacted") && !VALUE_WORD.test(part)) {
        searchWhole(part, standIn);
      }
    }
  };
  /** From now on `value` is found in every text, and so are its parts. */
  const search = (value: string | number): string => {
    const standIn = searchWhole(value);
    searchParts(value);
    return standIn;
  };

  const variables = Object.entries(env).flatMap(([name, value = ""]) =>
    VARIABLE.test(name) && value !== "" && !VALUE_WORD.test(value)
      ? [{ name, value }]
      : []
  );
  for (const { name, value } of variables) {
    searchWhole(value, `redacted-${name}`);
  }
  for (const { value } of variables) {
    searchParts(value, true);
  }
  for (const [name, value = ""] of Object.entries(env)) {
    if (BASE_URL.test(name)) {
      index.add(addressForms(value));
    }
  }
  for (const [value, { isTyped }] of secretsOf(entries.flatMap(readingsOf))) {
    const text = String(value);
    const isWord = VALUE_WORD.test(text) || (!isTyped && isPlainWord(text));
    if (STAND_IN.test(text) || isWord) {
      learn(value);
    } else {
      search(value);
    }
  }

  const hideIn = (text: string, { isName = false } = {}): string => {
    const layers = layersOf(text);
    const ranges = layers.flatMap((layer) =>
      [...index.rangesIn(layer.text, isName), ...index.cutIn(layer.text)].map(
        (range) => inSource(layer, range)
      )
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
            ?.standIn ?? search(value),
      })),
    ]);
  };

  const hideName = (value: string): string => hideIn(value, { isName: true });
  const secret = (value: string): string => {
    const isHidden =
      value === "" ||
      STAND_IN.test(value) ||
      standIns.has(value.replaceAll(EDGES, ""));
    if (isHidden) {
      return value;
    }
    return known.has(keyOf(value)) || isPlainWord(value)
      ? learn(value).standIn
      : search(value);
  };
  const toNumber = (value: number): number =>
    Number(standInFor(value, learn(value).number));
  const isKnownNumber = (value: number): boolean => {
    const text = String(value);
    return index
      .rangesIn(text, false)
      .some(({ end, start }) => end - start === text.length);
  };
  // The sign in front of a number can be a part of the secret, or not.
  const knownNumber = (value: number): number => {
    const found = [value, Math.abs(value)].find(isKnownNumber);
    return found === undefined ? value : toNumber(found);
  };
  const visit: Visit = {
    secret,
    secretNumber: toNumber,
    cookie: secret,
    whole: (value) => hideIn(value),
    known: (value) => hideIn(value),
    name: hideName,
    knownNumber,
  };
  const hideText = (text: string): string => cleanText(text, visit, ANSWER);
  // The address as a whole first: a secret with a "/" in it is not found in the pieces between.
  const cleaned = (entry: SavedEntry): SavedEntry => {
    const { request } = entry;
    const [origin, path] = halvesOf(request.url);
    const url = `${origin}${hideName(path)}`;
    return cleanEntry({ ...entry, request: { ...request, url } }, visit);
  };
  const hideKnown = (text: string, isName = true): string =>
    replaceRanges(
      text,
      layersOf(text).flatMap((layer) =>
        index
          .rangesIn(layer.text, isName)
          .map((range) => inSource(layer, range))
      )
    );
  for (const entry of entries) {
    const { request, response } = entry;
    cleaned(entry);
    // Read with the names that hold a secret in an answer too: no script is made of this file, so "session" is one everywhere.
    for (const text of [
      halvesOf(request.url)[1],
      request.postData?.text ?? "",
      ...[...request.headers, ...response.headers].map(({ value }) => value),
    ]) {
      hideText(text);
    }
  }
  return {
    entry: cleaned,
    name: hideName,
    argument: (text) => hideKnown(text, false),
    known: hideKnown,
    file: (text) =>
      replaceRanges(
        text,
        layersOf(text).flatMap((layer) =>
          index
            .rangesIn(layer.text, true)
            .filter(({ start, end }) =>
              /\p{L}/u.test(layer.text.slice(start, end))
            )
            .map((range) => inSource(layer, range))
        )
      ),
    text: hideText,
    code: (text) =>
      cleanTexts(
        text
          .split(CHECKED_STATUS)
          .map((part, at) => (at % 2 === 0 ? hideKnown(part) : part))
          .join(""),
        hideText
      ),
  };
};

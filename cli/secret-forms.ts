// Pure: the ways in which a secret can be written in a text, and where they stand in it. hide.ts says what is a secret.

import { leaves, parseJson } from "../extension/lib/correlate.ts";
import { DIGITS } from "../extension/lib/redact-text.ts";
import { layersOf } from "./decoded.ts";

// "1" and "on" are in every text, and say nothing about a variable.
const MIN_SECRET = 3;
// As short as this, a value is looked for as a word of its own: "cat" is no secret in "concatenate".
export const MIN_ANYWHERE = 8;
const MIN_BASE64 = 6;
const MIN_PART = 6;
const MIN_CREDENTIAL = 4;
// What a field such as "tokenType" or "session" often holds: an ordinary word.
const LETTERS = /^[\p{L}\s_.:-]{1,15}$/u;
// Nobody can say these: "kqzvwxjh", "kqzv-wxjh".
const RANDOM_LETTERS =
  /[bcdfghjklmnpqrstvwxz]{5}|(?<![a-z])[bcdfghjklmnpqrstvwxz]{3,}[\s_.:-]+[bcdfghjklmnpqrstvwxz]{3,}(?![a-z])/iu;
const WORD_SIGN = /[\p{L}\p{N}]/u;
// "=" stands only at the end of base64. In front of it, it is the one of "name=value".
const BASE64_SIGN = /[\w+/-]/u;
const BASE64_END = /[\w+/=-]/u;
const BASE64 = /^[\w+/-]{6,}[=]{0,2}$/u;
export const JWT = /^eyJ[\w-]+\.[\w.-]*$/u;
const LEFT_OUT = "…";

/** A way to write a secret. `isPlain`: it is an ordinary word too. */
export interface Form {
  form: string;
  standIn: string;
  isPlain: boolean;
  isAnywhere: boolean;
  isBase64: boolean;
}
export interface Range {
  start: number;
  end: number;
  standIn: string;
}
export interface Index {
  add: (forms: Form[]) => void;
  /** Where a secret stands in `text`. In a name an ordinary word is none. */
  rangesIn: (text: string, isName: boolean) => Range[];
  /** The first words of a secret, when `text` was cut off behind them. */
  cutIn: (text: string) => Range[];
}

export const isPlainWord = (value: string): boolean =>
  LETTERS.test(value) && !RANDOM_LETTERS.test(value);

// ---------- the parts of a secret ----------

const tryTo = <T>(read: () => T, otherwise: T): T => {
  try {
    return read();
  } catch {
    return otherwise;
  }
};

/** The password in "user:password", which is written in base64 behind "Basic". */
const passwordIn = (word: string): string[] => {
  const text = BASE64.test(word)
    ? tryTo(
        () =>
          new TextDecoder("utf-8", { fatal: true }).decode(
            Buffer.from(word, "base64")
          ),
        ""
      )
    : "";
  const password = /^[^\p{C}:]+:(?<password>\P{C}+)$/u.exec(text)?.[1];
  return password === undefined ? [] : [password];
};

const longParts = (parts: string[]): string[] =>
  parts.filter((part) => part.length >= MIN_PART && !isPlainWord(part));

// What stands in front of a secret in a variable: "sid=", "Bearer ", "user:".
const BEFORE_SECRET = /^(?:[\w.$-]+=|[A-Za-z][\w-]* (?=\S+$)|[^\s:]+:(?!\/))/u;
/** Those of `parts` that are long enough, also decoded. What a person gave as a secret is one also when it is an ordinary word. */
const longEnough = (parts: string[]): string[] =>
  parts
    .flatMap((part) => layersOf(part).map(({ text }) => text))
    .filter(
      (part) =>
        part.length >= MIN_PART ||
        (part.length >= MIN_CREDENTIAL && !isPlainWord(part))
    );
// A cookie can hold "&" and ",", and a form ";". So a list is read with each choice of signs between its pieces.
const BETWEEN_PIECES = ["", ";"]
  .flatMap((set) => [set, `${set}&`])
  .flatMap((set) => [set, `${set},`])
  .flatMap((set) => [set, `${set}\n`])
  .filter((set) => set !== "")
  .map((set) => new RegExp(`[${set}]\\s*`, "u"));
// A word behind a sign or a scheme, whatever the rest is: "token = x", "<token>x<", "user:x@host". Not a name or a scheme itself.
const WORD_BEHIND =
  /(?<=[=:|>"'[(]\s*|\b(?:basic|bearer|digest|token)\s+)(?!(?:basic|bearer|digest|token)\s)[^\s=:|<>"'()[\]{};&,@]+(?![^\s=:|<>"'()[\]{};&,@]|["'\]]*\s*=|["'\]]+\s*:|:\s|:\/\/)/giu;
/** What a variable holds behind a name or a scheme, or in JSON. */
const credentialsIn = (text: string): string[] => {
  const behind = BETWEEN_PIECES.flatMap((between) => text.split(between))
    .filter((piece) => BEFORE_SECRET.test(piece))
    .map((piece) => piece.replace(BEFORE_SECRET, ""));
  const inJson = leaves(parseJson(text)).map(({ value }) => String(value));
  return longEnough([
    ...new Set([...behind, ...inJson, ...(text.match(WORD_BEHIND) ?? [])]),
  ]);
};

const partsOfAddress = (value: string, isVariable: boolean): string[] => {
  const { username, password, pathname, search, hash } = new URL(value);
  const given = [search, hash].flatMap((query) => [
    ...new URLSearchParams(query.replace(/^#/u, "")).values(),
  ]);
  const others = pathname.split("/").filter((part) => !isPlainWord(part));
  // Without a password, the user is the secret.
  const isUser = password !== "" && isPlainWord(username);
  return [
    tryTo(() => decodeURIComponent(password), password),
    ...(isVariable
      ? longEnough([...given, ...others, ...(isUser ? [] : [username])])
      : longParts(given)),
  ];
};

/**
 * What is a secret of its own in `value`: the token behind "Bearer", the id in a signed cookie, each of several cookies, the password in an
 * address. Not the parts of a JWT: the first one is the same in many. `isVariable`: a person has said that it is a secret.
 */
export const partsOf = (value: string, isVariable: boolean): string[] => {
  const parts = layersOf(value).flatMap(({ text }) => {
    if (text.includes("://") && URL.canParse(text)) {
      return [text, ...partsOfAddress(text, isVariable)];
    }
    const words = text.split(/[\s;,"{}]+/u);
    const pieces = words.flatMap((word) =>
      JWT.test(word) ? [word] : [word, ...word.split(/[:.=&|]+/u)]
    );
    return [
      text,
      ...words.flatMap(passwordIn),
      ...longParts(pieces),
      ...(isVariable ? credentialsIn(text) : []),
    ];
  });
  return [...new Set(parts)].filter((part) => part !== "" && part !== value);
};

// ---------- the ways to write it ----------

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

export const formsOf = (value: string, standIn: string): Form[] => {
  const about = { standIn, isPlain: isPlainWord(value) };
  const isAnywhere = value.length >= MIN_ANYWHERE;
  const raw = [
    value,
    value.replaceAll(" ", "+"),
    value.trim(),
    // an accent can be a sign of its own
    value.normalize("NFC"),
    value.normalize("NFD"),
    // as JSON gives it back: without a zero in front, and only as exact as a number can be
    ...(DIGITS.test(value) ? [String(Number(value))] : []),
  ];
  // as a name of a file, a part of an address or a variable: "open-sesame", "openSesame"
  const words = value.match(/[\p{L}\p{N}]+/gu) ?? [];
  const joined = ["-", "_", ""].map((sign) => words.join(sign));
  const whole = Buffer.from(value).toString("base64");
  return [
    ...[...new Set([...raw, ...joined])].map((form) => ({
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

// ---------- where it stands ----------

/** `text` in small letters. Each sign keeps its place: a letter that gets longer stays as it is. */
const inSmall = (text: string): string =>
  text.replaceAll(/\p{Lu}/gu, (sign) => {
    const small = sign.toLowerCase();
    return small.length === sign.length ? small : sign;
  });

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

const join = (form: Form, before: Form | undefined): Form => ({
  ...form,
  ...before,
  isAnywhere: form.isAnywhere || before?.isAnywhere === true,
});

/** Finds the ways to write a secret in a text. Looked up by their first signs and their length, so that thousands cost no more than one. */
export const makeIndex = (): Index => {
  const exact = new Map<string, Form>();
  // in capital or small letters, which makes a difference in base64 only
  const small = new Map<string, Form>();
  const lengths = new Map<string, number[]>();
  const formAt = (
    { text, lower, done }: { text: string; lower: string; done: number },
    at: number,
    isName: boolean
  ): Form | undefined => {
    const all = lengths.get(lower.slice(at, at + MIN_SECRET)) ?? [];
    // What ends before `done` is inside of a secret that was found.
    const fitting = all.filter(
      (length) => at + length > done && at + length <= text.length
    );
    for (const length of fitting) {
      const form =
        exact.get(text.slice(at, at + length)) ??
        small.get(lower.slice(at, at + length));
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
        const lower = inSmall(form.form);
        exact.set(form.form, join(form, exact.get(form.form)));
        if (!form.isBase64) {
          small.set(lower, join(form, small.get(lower)));
        }
        const key = lower.slice(0, MIN_SECRET);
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
      const lower = inSmall(text);
      let done = 0;
      for (let at = 0; at + MIN_SECRET <= text.length; at += 1) {
        const found = formAt({ text, lower, done }, at, isName);
        if (found !== undefined) {
          const { form, standIn, isBase64 } = found;
          const range = { start: at, end: at + form.length, standIn };
          // Another secret can begin inside of this one, but not inside of base64, which goes as a whole.
          const all = isBase64 ? widenBase64(text, range) : range;
          ranges.push(all);
          done = all.end;
          at = isBase64 ? done - 1 : at;
        }
      }
      return ranges;
    },
    cutIn: (text) => {
      if (!text.endsWith(LEFT_OUT)) {
        return [];
      }
      const end = text.length - LEFT_OUT.length;
      const lower = inSmall(text.slice(0, end));
      const startOf = (form: string): number => {
        for (let length = form.length - 1; length >= MIN_SECRET; length -= 1) {
          const start = end - length;
          if (
            lower.endsWith(form.slice(0, length)) &&
            !WORD_SIGN.test(lower.charAt(start - 1))
          ) {
            return start;
          }
        }
        return end;
      };
      // The last word is left out already (answer.ts), so only a secret of several words can have a beginning there.
      return [...small]
        .filter(([form]) => /[\s"]/u.test(form))
        .map(([form, { standIn }]) => ({ start: startOf(form), end, standIn }))
        .filter(({ start }) => start < end);
    },
  };
};

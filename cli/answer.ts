// Pure: what the API answered, read from the bytes that watch.ts kept.

import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";

import { parseJson } from "../extension/lib/correlate.ts";
import type { Json, NamedValue } from "../extension/lib/types.ts";
import type { PlayedCall } from "./sealed.ts";

/** The body of an answer. One that is no JSON, form or plain text is `left out`: nobody can say what stands in it. */
export type Body =
  | { kind: "empty" }
  | { kind: "json"; text: string; json: Json }
  | { kind: "text"; text: string }
  | { kind: "left out"; what: string };
/** The answer to one call of the test. */
export interface Answer extends PlayedCall {
  /** What it was sent on from before this answer came. */
  hops: PlayedCall[];
  /** It was sent on, and from there no answer came. */
  isOnTheWay: boolean;
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const DECODERS = new Map([
  ["gzip", gunzipSync],
  ["x-gzip", gunzipSync],
  ["deflate", inflateSync],
  ["br", brotliDecompressSync],
]);
// A small answer can unpack to one that fills the memory.
const MAX_UNPACKED = 64 * 1024 * 1024;
const MARKUP = /html|xml|svg/iu;
const STARTS_AS_MARKUP = /^\uFEFF?\s*<[!?a-z]/iu;
const KB = 1024;

export const headerOf = (headers: NamedValue[], name: string): string =>
  headers.find((header) => header.name.toLowerCase() === name)?.value ?? "";

export const sizeOf = (bytes: number): string =>
  bytes < KB
    ? `${bytes} bytes`
    : `${Math.round(bytes / KB).toLocaleString("en-US")} KB`;

const isSentOn = ({ status, headers }: PlayedCall): boolean =>
  REDIRECTS.has(status) && headerOf(headers, "location") !== "";

/** The answers to the calls of the test. Playwright follows a redirect by itself, so that is one call. */
export const answersOf = (calls: PlayedCall[]): Answer[] => {
  const answers: Answer[] = [];
  let start = 0;
  for (const [index, call] of calls.entries()) {
    if (!isSentOn(call) || index === calls.length - 1) {
      const hops = calls.slice(start, index);
      answers.push({ ...call, hops, isOnTheWay: isSentOn(call) });
      start = index + 1;
    }
  }
  return answers;
};

const unpack = (bytes: Buffer, encodings: string): Buffer => {
  const names = encodings
    .toLowerCase()
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "" && name !== "identity");
  let unpacked = bytes;
  for (const name of names.toReversed()) {
    const decode = DECODERS.get(name);
    if (decode === undefined) {
      throw new Error(`The encoding ${name} is not known.`);
    }
    unpacked = decode(unpacked, { maxOutputLength: MAX_UNPACKED });
  }
  return unpacked;
};

// The last word of a text, or what stands after its last quote.
const LAST_PIECE = /[^\s"]+$/u;
/** Where the connection ended can be in the middle of a secret, and half of one is not found. So the last piece goes. */
const withoutHalf = (text: string): string =>
  parseJson(text) === undefined ? text.replace(LAST_PIECE, "…") : text;

/** The text of an answer, or null when its bytes are none. */
const textOf = ({ body, headers, isWhole }: PlayedCall): string | null => {
  if (body === null) {
    return null;
  }
  const charset = /charset="?(?<name>[\w-]+)/iu.exec(
    headerOf(headers, "content-type")
  )?.[1];
  try {
    const bytes = unpack(
      Buffer.from(body, "base64"),
      headerOf(headers, "content-encoding")
    );
    const text = new TextDecoder(charset ?? "utf-8", { fatal: true }).decode(
      bytes
    );
    if (text.includes("\0")) {
      return null;
    }
    return isWhole ? text : withoutHalf(text);
  } catch {
    // Not text, cut off, or packed in a way that is not known.
    return null;
  }
};

/** The type that the server gave, without its options. Only the signs that a type can have. */
const typeOf = ({ headers }: PlayedCall): string =>
  /^[\w.+-]+\/[\w.+-]{1,60}/u.exec(headerOf(headers, "content-type"))?.[0] ??
  "no type";

export const bodyOf = (call: PlayedCall): Body => {
  if (call.size === 0) {
    return { kind: "empty" };
  }
  const text = textOf(call);
  const what = `${typeOf(call)}, ${sizeOf(call.size)}`;
  if (text === null) {
    return { kind: "left out", what };
  }
  const json = parseJson(text);
  if (json !== undefined) {
    return { kind: "json", text, json };
  }
  return MARKUP.test(typeOf(call)) || STARTS_AS_MARKUP.test(text)
    ? { kind: "left out", what }
    : { kind: "text", text };
};

/** All text of an answer, for the search for secrets: also of one that is left out. */
export const rawTextOf = (call: PlayedCall): string => textOf(call) ?? "";

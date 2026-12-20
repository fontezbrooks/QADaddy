// Pure: the recorded request, its answer and the answer of now as short texts without secrets, for the file that failure-text.ts writes.

import { parseJson } from "../extension/lib/correlate.ts";
import { savedEntry } from "../extension/lib/recording.ts";
import type {
  NamedValue,
  PlannedStep,
  SavedEntry,
} from "../extension/lib/types.ts";
import { bodyOf, headerOf, rawTextOf, sizeOf } from "./answer.ts";
import type { Answer } from "./answer.ts";
import type { FieldPath } from "./differences.ts";
import { statusText } from "./failure-text.ts";
import type { ShownAnswer } from "./failure-text.ts";
import type { Hider } from "./hide.ts";
import type { PlayedCall } from "./sealed.ts";
import { clip, firstDifference, shortenJson, shortenText } from "./shorten.ts";

// The file is made to be pasted into a chat, so all of it stays at about 25,000 characters. That is 6,000 to 8,000 tokens.
const MAX_ANSWER = 4000;
const MAX_REQUEST = 2000;
const MAX_HEADER = 200;
// What an answer says about itself that helps to find a cause.
const SHOWN_HEADERS = new Set([
  "content-type",
  "location",
  "retry-after",
  "www-authenticate",
  "allow",
]);

/** An answer of now as an entry, so that the redaction can walk it. */
export const liveEntry = (call: PlayedCall): SavedEntry => {
  const saved = savedEntry({
    request: { method: call.method, url: call.url, headers: [] },
    response: {
      status: call.status,
      headers: call.headers,
      content: {
        mimeType: headerOf(call.headers, "content-type"),
        text: rawTextOf(call),
      },
    },
  });
  // A recording that is saved has two of the headers. Each of the others can hold a secret too.
  return { ...saved, response: { ...saved.response, headers: call.headers } };
};

// ---------- one answer ----------

/** A body without its secrets, as short as `limit` asks. `at` is the place in a text that has to stay. */
const shownBody = (
  text: string,
  limit: number,
  { keep = [], at = 0 }: { keep?: FieldPath[]; at?: number } = {}
): Pick<ShownAnswer, "body" | "note"> => {
  const json = parseJson(text);
  const whole = json === undefined ? text : JSON.stringify(json, null, 2);
  const body =
    json === undefined
      ? shortenText(text, limit, at)
      : shortenJson(json, limit, keep);
  return {
    body,
    note:
      body === whole
        ? ""
        : `Shortened: the whole body has ${whole.length.toLocaleString("en-US")} characters. The places with "…" say what is left out.`,
  };
};

const pathOf = (url: string): string => {
  const { pathname, search } = new URL(url);
  return `${pathname}${search}`;
};
const headersOf = (
  headers: NamedValue[],
  isShown: (name: string) => boolean
): string[] =>
  headers
    .filter(({ name }) => isShown(name.toLowerCase()))
    .map(({ name, value }) => `${name}: ${clip(value, MAX_HEADER)}`);

/** The headers of an answer. An address in one can hold a session, as a field of the answer can. */
const answerHeaders = (headers: NamedValue[], hider: Hider): string[] =>
  headersOf(
    headers.map(({ name, value }) => ({ name, value: hider.text(value) })),
    (name) => SHOWN_HEADERS.has(name)
  );

export const ofNow = (
  answer: Answer,
  hider: Hider,
  { keep, other }: { keep: FieldPath[]; other: string }
): ShownAnswer => {
  const { response } = hider.entry(liveEntry(answer));
  const [first = answer] = answer.hops;
  const body = bodyOf(answer);
  const head = [
    `${first.method} ${hider.text(pathOf(first.url))}`,
    ...answer.hops.map(({ status, headers }) =>
      hider.text(
        `${statusText(status)}, sent on to ${headerOf(headers, "location")}`
      )
    ),
    ...(answer.hops.length === 0
      ? []
      : [`${answer.method} ${hider.text(pathOf(answer.url))}`]),
    `HTTP ${statusText(answer.status)}`,
    ...answerHeaders(response.headers, hider),
  ];
  const cut = answer.isWhole
    ? ""
    : "The connection ended in the middle of this answer. Its last word is left out, because it can be a part of a secret.";
  if (body.kind === "empty") {
    return { head, body: "", note: cut || "It has no body." };
  }
  if (body.kind === "left out") {
    // The type itself is text from the server, so it stands in the block only.
    const type =
      headerOf(response.headers, "content-type") === ""
        ? "The server gave no type."
        : "Its type is the Content-Type above.";
    return {
      head,
      body: "",
      note: `${cut === "" ? "" : `${cut} `}The body is left out, because it is not JSON, a form or plain text: ${body.size}. ${type}`,
    };
  }
  const text = response.content.text ?? "";
  const shown = shownBody(text, MAX_ANSWER, {
    keep,
    at: firstDifference(text, other),
  });
  return {
    head,
    body: shown.body,
    note: [cut, shown.note].filter(Boolean).join(" "),
  };
};

const MARKUP = /html|xml|svg|^image|^audio|^video|^font|pdf|octet/iu;
export const ofRecording = (
  { response }: SavedEntry,
  hider: Hider,
  { keep, other }: { keep: FieldPath[]; other: string }
): ShownAnswer => {
  const { text } = response.content;
  const head = [
    response.status === 0
      ? "No answer was recorded."
      : `HTTP ${statusText(response.status)}`,
    ...answerHeaders(response.headers, hider),
  ];
  if (text === undefined || text === "") {
    return { head, body: "", note: "The recording has no body for it." };
  }
  if (parseJson(text) === undefined && MARKUP.test(response.content.mimeType)) {
    return {
      head,
      body: "",
      note: `The body is left out, because it is not JSON, a form or plain text: ${sizeOf(text.length)}.`,
    };
  }
  return {
    head,
    ...shownBody(text, MAX_ANSWER, { keep, at: firstDifference(text, other) }),
  };
};

export const ofRequest = (
  { request }: SavedEntry,
  step: PlannedStep
): ShownAnswer => {
  const sent = new Set(step.headers.map(({ name }) => name.toLowerCase()));
  return {
    head: [
      `${request.method} ${pathOf(request.url)}`,
      ...headersOf(request.headers, (name) => sent.has(name)),
    ],
    ...shownBody(request.postData?.text ?? "", MAX_REQUEST),
  };
};

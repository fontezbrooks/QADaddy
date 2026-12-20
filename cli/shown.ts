// Pure: the recorded request, its answer and the answer of now as names and kinds, for the file that failure-text.ts writes.

import { formFields, parseJson } from "../extension/lib/correlate.ts";
import type {
  Entry,
  NamedValue,
  PlannedStep,
  Step,
} from "../extension/lib/types.ts";
import { bodyOf, headerOf, sizeOf } from "./answer.ts";
import type { Answer } from "./answer.ts";
import type { FieldPath } from "./differences.ts";
import { statusText } from "./failure-text.ts";
import type { ShownAnswer } from "./failure-text.ts";
import { addressOf, methodOf, statusOf } from "./masked-plan.ts";
import { fieldLines, formName, headerKind, kindOf } from "./shapes.ts";
import type { NameOf } from "./shapes.ts";

// The file is made to be pasted into a chat, so each list in it is short.
const MAX_LIST = 2500;
// What an answer says about itself that helps to find a cause.
const SHOWN_HEADERS = new Set([
  "content-type",
  "location",
  "retry-after",
  "www-authenticate",
  "allow",
]);

/** As many of `lines` as fit into `limit`, and how many more there are. */
export const listed = (lines: string[], limit = MAX_LIST): string[] => {
  let length = 0;
  const end = lines.findIndex((line) => {
    length += line.length + 1;
    return length > limit;
  });
  return end === -1
    ? lines
    : [...lines.slice(0, end), `… ${lines.length - end} more`];
};

// ---------- one answer ----------

/** What is told of a body: its fields, or its kind. */
const bodyLines = (
  text: string,
  headers: NamedValue[],
  nameOf: NameOf,
  keep: FieldPath[] = []
): string[] => {
  const json = parseJson(text);
  if (json !== undefined) {
    return fieldLines(json, nameOf, keep);
  }
  const form = formFields({ headers, body: text });
  return form === null
    ? [`the whole answer: ${kindOf(text)}`]
    : listed(
        form.fields.map(
          ({ name, value }) => `${formName(name, nameOf)}: ${kindOf(value)}`
        )
      );
};

/** An address that an answer leads to from the one at `from`. */
const leadsTo = (location: string, from: string, nameOf: NameOf): string => {
  if (!URL.canParse(location, from)) {
    return `{${kindOf(location)}}`;
  }
  const to = new URL(location, from);
  const site = to.origin === new URL(from).origin ? "" : "{another site}";
  return `${site}${addressOf(to.href, nameOf)}`;
};
const answerHeaders = (
  headers: NamedValue[],
  url: string,
  nameOf: NameOf
): string[] =>
  headers.flatMap(({ name, value }) => {
    const known = name.toLowerCase();
    if (!SHOWN_HEADERS.has(known)) {
      return [];
    }
    const shown =
      known === "location"
        ? leadsTo(value, url, nameOf)
        : headerKind(name, value);
    return [`${nameOf(name)}: ${shown}`];
  });
const leftOut = (size: string): string =>
  `The body is left out, because it is not JSON, a form or plain text: ${size}.`;

export const ofNow = (
  answer: Answer,
  nameOf: NameOf,
  keep: FieldPath[]
): ShownAnswer => {
  const called = ({ method, url }: Pick<Answer, "method" | "url">): string =>
    `${methodOf(method)} ${addressOf(url, nameOf)}`;
  const [first = answer] = answer.hops;
  const head = [
    called(first),
    ...answer.hops.map(
      ({ status, headers, url }) =>
        `${statusText(status)}, sent on to ${leadsTo(headerOf(headers, "location"), url, nameOf)}`
    ),
    ...(answer.hops.length === 0 ? [] : [called(answer)]),
    `HTTP ${statusText(answer.status)}`,
    ...answerHeaders(answer.headers, answer.url, nameOf),
  ];
  const cut = answer.isWhole
    ? []
    : ["The connection ended in the middle of this answer."];
  const body = bodyOf(answer);
  if (body.kind === "empty") {
    return { head, body: [], note: cut[0] ?? "It has no body." };
  }
  if (body.kind === "left out") {
    return { head, body: [], note: [...cut, leftOut(body.size)].join(" ") };
  }
  return {
    head,
    body: bodyLines(body.text, answer.headers, nameOf, keep),
    note: cut.join(" "),
  };
};

const MARKUP = /html|xml|svg|^image|^audio|^video|^font|pdf|octet/iu;
export const ofRecording = (
  { request, response }: Entry,
  nameOf: NameOf,
  keep: FieldPath[]
): ShownAnswer => {
  const status = statusOf(response?.status ?? 0);
  const headers = response?.headers ?? [];
  const { text = "", mimeType = "" } = response?.content ?? {};
  const head = [
    status === 0 ? "No answer was recorded." : `HTTP ${statusText(status)}`,
    ...answerHeaders(headers, request.url, nameOf),
  ];
  if (text === "") {
    return { head, body: [], note: "The recording has no body for it." };
  }
  return parseJson(text) === undefined && MARKUP.test(mimeType)
    ? { head, body: [], note: leftOut(sizeOf(text.length)) }
    : { head, body: bodyLines(text, headers, nameOf, keep), note: "" };
};

/** The recorded request, with those of its headers that the test sends too. */
export const ofRequest = (
  { method, url, headers, body }: Step,
  planned: PlannedStep,
  nameOf: NameOf
): ShownAnswer => {
  const sent = new Set(planned.headers.map(({ name }) => name.toLowerCase()));
  const lines = body === null ? [] : bodyLines(body, headers, nameOf);
  return {
    head: [
      `${methodOf(method)} ${addressOf(url, nameOf)}`,
      ...headers
        .filter(({ name }) => sent.has(name.toLowerCase()))
        .map(
          ({ name, value }) => `${nameOf(name)}: ${headerKind(name, value)}`
        ),
    ],
    body: lines.map((line) =>
      line.replace(/^the whole answer(?=:)/u, "the whole body")
    ),
    note: "",
  };
};

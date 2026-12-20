// Pure: the answers of a recording as a HAR file from which Playwright's routeFromHAR() answers the calls of a page. The file is made to go
// into git, so it holds only what Playwright reads: the method, the address, the body of a POST, the status, and the kind and the body of the answer.
// What Playwright 1.50 to 1.66 does with it: the method and the address have to be the same, sign for sign, and so has the body of a
// POST. The body of a PUT or PATCH is not looked at. When several entries fit, the first one wins.

import { expected, parseJson } from "./correlate.ts";
import { entryToStep, originOf } from "./har.ts";
import { standInsIn } from "./redact-text.ts";
import type { Entry, NamedValue, SavedEntry, Step } from "./types.ts";

/** `count` is the number of entries in `text`. `leftOut` names each call that the file cannot answer, by method and path, with the reason. */
export interface Mocks {
  text: string;
  count: number;
  leftOut: string[];
}

/** A recorded call: as Chrome delivered it, as a step, and without its secrets. */
interface Call {
  raw: Entry;
  step: Step;
  cleaned: SavedEntry;
}
interface Answer {
  status: number;
  type: string;
  text: string;
}
/** What can be in the file for a call. Calls with the same `key` are one for Playwright. */
interface Mock {
  key: string;
  entry: SavedEntry;
  /** The stand-ins that a page has to send. */
  needed: string[];
  /** The stand-ins that a page gets. */
  given: string[];
}
/** A call of the recording with its mock, or with the reason why it has none. */
interface Judged {
  key: string;
  name: string;
  why: string;
  mock: Mock | null;
}

// No date of the recording and no version of QADaddy: the same answers give the same file, so a change in git is a change of an answer.
const CREATOR = { name: "QADaddy", version: "1" };
const NO_DATE = "1970-01-01T00:00:00.000Z";
const HTTP = "HTTP/1.1";

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const FIRST_STATUS = 200;
const LAST_STATUS = 599;
const NOT_MODIFIED = 304;
const OK = 200;
const MULTIPART = /^\s*multipart\/form-data\b/iu;
const CHARSET = /;\s*charset=[^;]*/iu;
const HASH = /#.*$/su;
// A stand-in that each way of writing an address or a form leaves as it is.
const SAME_EVERYWHERE = /^[\w.-]+$/u;

const NO_ANSWER = "it got no answer";
const LOST = "the recording does not have its answer";
const NO_TEXT = "its answer is no text, so no secret can be looked for in it";
const NO_TARGET =
  "it is a redirect, and the recording does not have the answer that it leads to";
const NO_BODY = "the recording does not have its body";
const OTHER_JSON =
  "its body is not written as JSON.stringify writes it, so it cannot be kept exactly";
const SECRET =
  "it sent a secret, and no page sends the stand-in that takes its place";

const headerIn = (
  headers: NamedValue[] | null | undefined,
  wanted: string
): string | undefined =>
  headers?.find(({ name }) => name.toLowerCase() === wanted)?.value;
const addressSent = ({ raw }: Call): string =>
  raw.request.url.replace(HASH, "");

// ---------- the answer of a call ----------

/** The call that a redirect led to. It was sent after the redirect came, so a chain of them has an end. */
const targetOf = (call: Call, calls: Call[]): Call | undefined => {
  const base = call.raw.request.url;
  const location = headerIn(call.raw.response?.headers, "location");
  if (location === undefined || !URL.canParse(location, base)) {
    return undefined;
  }
  const address = new URL(location, base).href.replace(HASH, "");
  return calls
    .slice(calls.indexOf(call) + 1)
    .find((later) => addressSent(later) === address);
};

/** What the page got for the call, or the reason why the file cannot give it. */
const answerOf = (call: Call, calls: Call[]): Answer | string => {
  const { raw, step, cleaned } = call;
  const { status } = step;
  if (step.leftOut !== null) {
    return step.leftOut;
  }
  if (status < FIRST_STATUS || status > LAST_STATUS) {
    return NO_ANSWER;
  }
  // Followed here, so that the file needs no address of a redirect.
  if (REDIRECTS.has(status)) {
    const target = targetOf(call, calls);
    return target === undefined ? NO_TARGET : answerOf(target, calls);
  }
  const { headers, content } = cleaned.response;
  const recorded = raw.response?.content;
  if (!content.text && step.method !== "HEAD") {
    if (recorded?.text) {
      return NO_TEXT;
    }
    if (step.bodyLost || status === NOT_MODIFIED || (recorded?.size ?? 0) > 0) {
      return LOST;
    }
  }
  return {
    // The browser took the body from its cache, and the page saw a 200.
    status: status === NOT_MODIFIED ? OK : status,
    // The file is UTF-8, whatever the answer was.
    type: (headerIn(headers, "content-type") ?? content.mimeType).replace(
      CHARSET,
      "; charset=utf-8"
    ),
    text: content.text ?? "",
  };
};

// ---------- what Playwright compares ----------

/** The address for the file. An empty query is the one thing that the cleaned address lacks. */
const addressOf = (call: Call): string => {
  const { url } = call.cleaned.request;
  return addressSent(call).endsWith("?") && !url.includes("?")
    ? `${url}?`
    : url;
};

/** Why the body of a POST cannot be in the file, or "". */
const wrongBody = ({ raw, step }: Call): string => {
  if (step.body === null) {
    return Number(headerIn(raw.request.headers, "content-length")) > 0
      ? NO_BODY
      : "";
  }
  // Its secrets are looked for in what it means, and then it is written anew.
  const json = parseJson(step.body);
  const isObject = json !== null && typeof json === "object";
  return isObject && JSON.stringify(json) !== step.body ? OTHER_JSON : "";
};

/** The stand-ins that a page has to send, or null when a page can write one of them in another way than the file has it. */
const neededBy = (url: string, body: string): string[] | null => {
  const inUrl = standInsIn(url);
  const inBody = standInsIn(body);
  // JSON has one way to write them.
  const encoded = parseJson(body) === undefined ? [...inUrl, ...inBody] : inUrl;
  return encoded.every((standIn) => SAME_EVERYWHERE.test(standIn))
    ? [...inUrl, ...inBody]
    : null;
};

// ---------- the file ----------

/** `body` is the body of a POST. */
const entryOf = (
  { cleaned }: Call,
  url: string,
  body: string | null,
  { status, type, text }: Answer
): SavedEntry => {
  const { method, headers, postData } = cleaned.request;
  const sent = headerIn(headers, "content-type") ?? "";
  return {
    startedDateTime: NO_DATE,
    time: 0,
    request: {
      method,
      url,
      httpVersion: HTTP,
      // Playwright needs the boundary, because it is another one in each call.
      headers:
        body !== null && MULTIPART.test(sent)
          ? [{ name: "Content-Type", value: sent }]
          : [],
      queryString: [],
      cookies: [],
      headersSize: -1,
      bodySize: -1,
      // Also when it is empty: an entry without one answers a POST with any body.
      ...(body === null
        ? {}
        : { postData: { mimeType: postData?.mimeType ?? "", text: body } }),
    },
    response: {
      status,
      statusText: "",
      httpVersion: HTTP,
      headers: type === "" ? [] : [{ name: "Content-Type", value: type }],
      cookies: [],
      content: { size: -1, mimeType: type, text },
      redirectURL: "",
      headersSize: -1,
      bodySize: -1,
    },
    cache: {},
    timings: { send: 0, wait: 0, receive: 0 },
  };
};

/** `isGiven(standIn)` says whether an answer before the call has it. Only then a page can send it. */
const judge = (
  call: Call,
  calls: Call[],
  isGiven: (standIn: string) => boolean
): Judged => {
  const { method, postData } = call.cleaned.request;
  const url = addressOf(call);
  const body = method === "POST" ? (postData?.text ?? "") : null;
  const key = `${method} ${url}\n${body ?? ""}`;
  const name = `${method} ${new URL(url).pathname}`;
  const leftOut = (why: string): Judged => ({ key, name, why, mock: null });

  const answer = answerOf(call, calls);
  if (typeof answer === "string") {
    return leftOut(answer);
  }
  const why = body === null ? "" : wrongBody(call);
  if (why !== "") {
    return leftOut(why);
  }
  const needed = neededBy(url, body ?? "");
  if (needed === null || !needed.every(isGiven)) {
    return leftOut(SECRET);
  }
  const entry = entryOf(call, url, body, answer);
  const given = standInsIn(answer.text);
  // When settled() takes it out, that is the reason.
  return { key, name, why: SECRET, mock: { key, entry, needed, given } };
};

/**
 * The newest mock of each key. One that needs a stand-in which no answer among them gives is taken out, and then another one
 * can lack what that one gave.
 */
const settled = (mocks: Mock[]): Mock[] => {
  const newest = [...new Map(mocks.map((mock) => [mock.key, mock])).values()];
  const given = new Set(newest.flatMap((mock) => mock.given));
  const left = mocks.filter(({ needed }) =>
    needed.every((standIn) => given.has(standIn))
  );
  return left.length === mocks.length ? newest : settled(left);
};

const hasBody = ({ request }: SavedEntry): boolean =>
  Boolean(request.postData?.text);

/** `recorded` are all calls of a recording in their order, and `cleaned` the same ones without their secrets. None in `origins` keeps all. */
export const generateMocks = (
  recorded: Entry[],
  cleaned: SavedEntry[],
  origins: string[]
): Mocks => {
  const calls = recorded
    .map((raw, index) => ({
      raw,
      step: entryToStep(raw),
      cleaned: expected(cleaned[index], "the call without its secrets"),
    }))
    .filter(
      ({ raw }) =>
        origins.length === 0 ||
        origins.includes(originOf(raw.request.url) ?? "")
    );
  // The first answer that has a stand-in. A later one in the list replaces an earlier one, so the list is turned around.
  const firstGiven = new Map(
    calls
      .flatMap((call, index) =>
        standInsIn(call.cleaned.response.content.text ?? "").map(
          (standIn): [standIn: string, index: number] => [standIn, index]
        )
      )
      .toReversed()
  );
  const judged = calls.map((call, index) =>
    judge(call, calls, (standIn) => (firstGiven.get(standIn) ?? index) < index)
  );
  const mocks = settled(judged.flatMap(({ mock }) => mock ?? []));
  const keys = new Set(mocks.map(({ key }) => key));
  // The first one wins. So the newest comes first, and before all of them those without a body, which a POST without one would get too.
  const entries = mocks
    .map(({ entry }) => entry)
    .toReversed()
    .toSorted((a, b) => Number(hasBody(a)) - Number(hasBody(b)));
  const log = { version: "1.2", creator: CREATOR, entries };
  return {
    text: `${JSON.stringify({ log }, null, 2)}\n`,
    count: entries.length,
    leftOut: [
      ...new Set(
        judged
          .filter(({ key }) => !keys.has(key))
          .map(({ name, why }) => `${name}: ${why}`)
      ),
    ],
  };
};

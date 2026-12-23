// Pure: turns HAR entries (as delivered by chrome.devtools.network, with the
// response body stored in response.content.text) into the steps the correlator
// and generators work on. No chrome.* calls here.

import { expected, isObject } from "./correlate.ts";
import { joinRepeated } from "./headers.ts";
import type { Content, Cookie, Entry, PostData, Step } from "./types.ts";

const API_RESOURCE_TYPES = new Set(["fetch", "xhr"]);

export const originOf = (url: string): string | null => {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
};

// "app.example.com/feed" or "localhost:3000", as a person types it or the address bar shows it: a
// scheme is added. A single word is not taken for an address.
const BARE_ADDRESS = /^(?:localhost|[^/:@]+\.[^/:@]+)(?::\d+)?(?:\/|$)/iu;
const LOCAL_ADDRESS = /^(?:localhost|127\.)/iu;
const withScheme = (item: string): string =>
  BARE_ADDRESS.test(item)
    ? `${LOCAL_ADDRESS.test(item) ? "http" : "https"}://${item}`
    : item;

interface ParsedOrigin {
  item: string;
  origin: string | null;
}
const isUsable = (
  entry: ParsedOrigin
): entry is ParsedOrigin & { origin: string } =>
  entry.origin !== null && entry.origin !== "null";

/** Splits "https://a.test, localhost:3000" into origins. Unparseable items are returned in `invalid`. */
export const parseOrigins = (
  text: string
): {
  origins: string[];
  invalid: string[];
} => {
  const items = text.split(/[\s,]+/u).filter(Boolean);
  const parsed = items.map((item): ParsedOrigin => ({
    item,
    origin: originOf(withScheme(item)),
  }));
  return {
    origins: [...new Set(parsed.filter(isUsable).map(({ origin }) => origin))],
    invalid: parsed.filter((entry) => !isUsable(entry)).map(({ item }) => item),
  };
};

const RSC_TYPE = /^\s*text\/x-component\s*(?:;|$)/iu;
const SERVER_ACTION =
  "Next.js Server Action: its id changes with every build and its body is in a format private to React";
// A page fetch returns a rendered page for the router, not API data.
const PAGE_FETCH =
  "Next.js page fetch (?_rsc=): it returns a rendered page, not API data, and its key changes with every build";
const RSC_ANSWER =
  "its answer is text/x-component, a format private to React, so no later step can use it";

/**
 * Why a script cannot replay this entry, or null when it can. Such an entry stays a step, so the
 * panel can show it, and the generators leave it out.
 */
export const leftOutReason = (entry: Entry): string | null => {
  const headers = new Set(
    (entry.request.headers ?? []).map(({ name }) => name.toLowerCase())
  );
  if (headers.has("next-action")) {
    return SERVER_ACTION;
  }
  const isRsc = RSC_TYPE.test(entry.response?.content?.mimeType ?? "");
  // A JSON API that happens to take an _rsc parameter is an ordinary call.
  if (
    new URL(entry.request.url).searchParams.has("_rsc") &&
    (isRsc || headers.has("rsc"))
  ) {
    return PAGE_FETCH;
  }
  return isRsc ? RSC_ANSWER : null;
};

// What every reader of an entry needs. The rest can be missing, and is taken to be what HAR 1.2 says when it is there.
const isEntry = (entry: unknown): entry is Entry =>
  isObject(entry) &&
  isObject(entry.request) &&
  typeof entry.request.method === "string" &&
  typeof entry.request.url === "string";

/** True for a fetch/XHR call to one of `origins`. An empty `origins` list means any origin. */
export const isApiEntry = (
  entry: unknown,
  origins: string[] = []
): entry is Entry => {
  if (
    !isEntry(entry) ||
    entry.request.method === "" ||
    entry.request.method.toUpperCase() === "OPTIONS"
  ) {
    return false;
  }
  // A page can also fetch data:, blob: and extension URLs. No script can send those.
  if (!/^https?:/iu.test(entry.request.url)) {
    return false;
  }
  const origin = originOf(entry.request.url);
  if (origin === null || (origins.length > 0 && !origins.includes(origin))) {
    return false;
  }
  // Chrome tags each entry with _resourceType. If it is ever missing, fall back to "the response is JSON",
  // or the entry is one a script cannot replay, which the panel still has to show.
  if (entry._resourceType) {
    return API_RESOURCE_TYPES.has(entry._resourceType);
  }
  return (
    /json/iu.test(entry.response?.content?.mimeType ?? "") ||
    leftOutReason(entry) !== null
  );
};

/** True for the load of a page: a GET of a document. A document sent by POST is a form, which can be a sign-in. */
export const isPageLoad = (entry: unknown): entry is Entry =>
  isEntry(entry) &&
  entry._resourceType === "document" &&
  entry.request.method.toUpperCase() === "GET" &&
  /^https?:/iu.test(entry.request.url);

/** When a call was sent, in ms. 0 when the entry does not say. */
export const startedAt = (entry: Entry): number => {
  const time = Date.parse(entry.startedDateTime ?? "");
  return Number.isNaN(time) ? 0 : time;
};

/** When a call had its whole answer, in ms. */
export const endOf = (entry: Entry): number =>
  startedAt(entry) + (entry.time ?? 0);

/**
 * The entries of the page that is open now, from Chrome's log of it (getHAR()), that had their whole answer before `at`: the calls a page
 * makes while it loads come before anybody can press Start. One that ended later is left to the listener, which gets it then. Nothing
 * when the log does not say which page an entry belongs to.
 */
export const loadedBefore = (log: unknown, at: number): Entry[] => {
  const pages = isObject(log) && Array.isArray(log.pages) ? log.pages : [];
  const entries =
    isObject(log) && Array.isArray(log.entries) ? log.entries : [];
  const last: unknown = pages.at(-1);
  const page = isObject(last) ? last.id : undefined;
  if (typeof page !== "string") {
    return [];
  }
  return entries.filter(
    (entry): entry is Entry =>
      isEntry(entry) &&
      entry.pageref === page &&
      (entry.response?.status ?? 0) > 0 &&
      endOf(entry) < at
  );
};

/** The entries that become steps, in the order they were sent. */
export const selectEntries = (
  entries: unknown[],
  origins: string[] = []
): Entry[] =>
  entries
    .filter((entry) => isApiEntry(entry, origins))
    .toSorted((a, b) => startedAt(a) - startedAt(b));

/** The addresses whose API calls the filter `origins` hides, as `{ origin, count }`, the most calls first. */
export const hiddenOrigins = (
  entries: unknown[],
  origins: string[]
): { origin: string; count: number }[] => {
  const hidden = entries.flatMap((entry) =>
    !isApiEntry(entry, origins) && isApiEntry(entry)
      ? (originOf(entry.request.url) ?? [])
      : []
  );
  return [...new Set(hidden)]
    .map((origin) => ({
      origin,
      count: hidden.filter((other) => other === origin).length,
    }))
    .toSorted((a, b) => b.count - a.count);
};

// The two clocks are rounded to a millisecond, each by itself.
export const CLOCK_SLACK_MS = 2;
const isViaWorker = (entry: Entry): boolean =>
  entry.response?._fetchedViaServiceWorker === true;
const bodyText = (entry: Entry): string => entry.response?.content?.text ?? "";

// True when `sent` is the request a service worker sent to answer the page's call `asked`. The worker's
// copy has no body, or the same one when the worker read it too (to put it into its cache). Another body
// is another call, and an answer from the cache needed no request.
const isWorkerCopy = (sent: Entry, asked: Entry): boolean => {
  const same = (read: (entry: Entry) => string | undefined): boolean =>
    read(sent) === read(asked);
  const delay = startedAt(sent) - startedAt(asked);
  return (
    isViaWorker(asked) &&
    asked.response?._serviceWorkerResponseSource !== "cache-storage" &&
    ["", bodyText(asked)].includes(bodyText(sent)) &&
    !isViaWorker(sent) &&
    !sent.isMerged &&
    !asked.isMerged &&
    same(({ request }) => request.method) &&
    same(({ request }) => request.url) &&
    same(({ request }) => request.postData?.text) &&
    delay >= -CLOCK_SLACK_MS &&
    delay <= (asked.time ?? 0) + CLOCK_SLACK_MS
  );
};

/**
 * `entries` with `entry` added. When a site's service worker passes a call on, Chrome delivers it
 * twice, in either order: the page's call, with the response body but not all headers, and the
 * worker's, with the headers and no body. They become one entry, or a replay would send it twice.
 */
export const addEntry = (entries: Entry[], entry: Entry): Entry[] => {
  const index = entries.findIndex(
    (other) => isWorkerCopy(entry, other) || isWorkerCopy(other, entry)
  );
  const other = entries[index];
  if (other === undefined) {
    return [...entries, entry];
  }
  const [asked, sent] = isViaWorker(entry) ? [entry, other] : [other, entry];
  const merged: Entry = {
    ...sent,
    isMerged: true,
    response: { ...sent.response, content: asked.response?.content },
  };
  return entries.with(index, merged);
};

const decodeContent = (content: Content | undefined): string | null => {
  if (typeof content?.text !== "string") {
    return null;
  }
  if (content.encoding !== "base64") {
    return content.text;
  }
  try {
    return new TextDecoder().decode(
      Uint8Array.from(atob(content.text), (char) => char.codePointAt(0) ?? 0)
    );
  } catch {
    return null;
  }
};

const FORM_TYPE = /^\s*application\/x-www-form-urlencoded\s*(?:;|$)/iu;

// ponytail: a form body with no text is rebuilt from params taken as decoded values, as the HAR
// spec has them. Chrome's params are still percent-encoded, but Chrome always sends the text too.
const requestBody = (postData: PostData | undefined): string | null => {
  if (typeof postData?.text === "string") {
    return postData.text;
  }
  const params = Array.isArray(postData?.params) ? postData.params : [];
  if (params.length === 0 || !FORM_TYPE.test(postData?.mimeType ?? "")) {
    return null;
  }
  return new URLSearchParams(
    params.map(({ name, value }) => [name ?? "", value ?? ""])
  ).toString();
};

type TimedCookie = Omit<Cookie, "expires"> & { expires: number };

// One Set-Cookie line -> its cookie, with `expires` as a time in ms (NaN when the cookie has none).
const parseSetCookie = (line: string, now: number): TimedCookie => {
  const [first, ...attributes] = line.split(";").map((part) => part.trim());
  const pair = expected(first, "the first part of a Set-Cookie line");
  const attribute = (wanted: string): string | undefined =>
    attributes
      .find((item) => item.toLowerCase().startsWith(`${wanted}=`))
      ?.slice(wanted.length + 1);
  const maxAge = Number(attribute("max-age"));
  const equals = pair.indexOf("=");
  return {
    name: equals === -1 ? "" : pair.slice(0, equals),
    value: pair.slice(equals + 1),
    expires: Number.isNaN(maxAge)
      ? Date.parse(attribute("expires") ?? "")
      : now + maxAge * 1000,
  };
};

/** The names of the cookies a response `set`, and of those it `ended`: empty, or already expired. */
const cookieNames = (entry: Entry): { set: string[]; ended: string[] } => {
  const started = Date.parse(entry.startedDateTime ?? "");
  const now = Number.isNaN(started) ? Date.now() : started;
  const recorded = entry.response?.cookies ?? [];
  const cookies =
    recorded.length > 0
      ? recorded.map(({ name, value, expires }): TimedCookie => ({
          name,
          value,
          expires: Date.parse(expires ?? ""),
        }))
      : (entry.response?.headers ?? [])
          .filter(({ name }) => name.toLowerCase() === "set-cookie")
          .flatMap(({ value }) => value.split("\n"))
          .map((line) => parseSetCookie(line, now));
  const isLive = ({ value, expires }: TimedCookie): boolean =>
    value !== "" && !(expires <= now);
  const names = (wanted: boolean): string[] => [
    ...new Set(
      cookies
        .filter((cookie) => cookie.name && isLive(cookie) === wanted)
        .map(({ name }) => name)
    ),
  ];
  const set = names(true);
  return { set, ended: names(false).filter((name) => !set.includes(name)) };
};

/**
 * True for a form that the browser sent itself, by another method than GET, whose answer set or ended a cookie: it can be a sign-in. It is
 * no call of the API and no script sends it. It is kept only so that pageCookiesOf() sees that the cookie is no longer the one a page load
 * handed out.
 */
export const isCookieForm = (entry: unknown): entry is Entry => {
  if (
    !isEntry(entry) ||
    entry._resourceType !== "document" ||
    entry.request.method.toUpperCase() === "GET" ||
    !/^https?:/iu.test(entry.request.url)
  ) {
    return false;
  }
  const { set, ended } = cookieNames(entry);
  return set.length + ended.length > 0;
};

const COOKIE_HEADER = /^cookie$/iu;

/** The names of the cookies a request sent. */
const sentCookies = (entry: Entry): string[] =>
  (entry.request.headers ?? [])
    .filter(({ name }) => COOKIE_HEADER.test(name))
    .flatMap(({ value }) => value.split(";"))
    .map((pair) => expected(pair.split("=")[0], "a name").trim());

// What a saved file says of the cookies that the site handed out. Anything else than a list of texts says nothing.
const savedPageCookies = ({ _pageCookies }: Entry): string[] =>
  Array.isArray(_pageCookies) &&
  _pageCookies.every((name) => typeof name === "string")
    ? _pageCookies
    : [];

/** A response that set or ended cookies, and those of them that a page load handed out: it set them, and had not sent them. */
interface CookieSetter {
  entry: Entry;
  origin: string | null;
  at: number;
  names: string[];
  handedOut: string[];
}

const cookieSetters = (entries: unknown[]): CookieSetter[] =>
  entries
    .filter(isEntry)
    .map((entry) => {
      const { set, ended } = cookieNames(entry);
      const sent = sentCookies(entry);
      return {
        entry,
        origin: originOf(entry.request.url),
        at: startedAt(entry),
        names: [...set, ...ended],
        handedOut: isPageLoad(entry)
          ? set.filter((name) => !sent.includes(name))
          : [],
      };
    })
    .filter(({ names }) => names.length > 0)
    .toSorted((a, b) => a.at - b.at);

/**
 * For each of `kept`, the names of the cookies that the site handed to anyone who loaded a page of its origin before the call: the last
 * response before it that set the cookie was a page load, and it had not sent the cookie. One that the browser sent along already is older
 * than the recording, and one that a later response set anew, such as a form that signs in, is no longer the one handed out.
 */
export const pageCookiesOf = (
  entries: unknown[],
  kept: Entry[]
): string[][] => {
  const setters = cookieSetters(entries);
  return kept.map((entry) => {
    const origin = originOf(entry.request.url);
    const isHandedOut = new Map<string, boolean>();
    for (const setter of setters) {
      if (
        setter.origin === origin &&
        setter.at <= startedAt(entry) &&
        setter.entry !== entry
      ) {
        for (const name of setter.names) {
          isHandedOut.set(name, setter.handedOut.includes(name));
        }
      }
    }
    return [...isHandedOut].filter(([, is]) => is).map(([name]) => name);
  });
};

/** `step` with the cookies that the site handed out before it, see Step.pageCookies. */
export const withPageCookies = (step: Step, names: string[]): Step => {
  const all = [...new Set([...(step.pageCookies ?? []), ...names])];
  return all.length === 0 ? step : { ...step, pageCookies: all };
};

// Statuses whose response has no body. 0 is a call that got no response.
const NO_BODY_STATUSES = new Set([0, 204, 205, 304]);

/** The step of one entry. Throws for anything without a request that has a method and an address. */
export const entryToStep = (entry: unknown): Step => {
  if (!isEntry(entry)) {
    throw new Error("This is not an entry of a HAR file.");
  }
  const { request, response } = entry;
  const status = response?.status ?? 0;
  const { set, ended } = cookieNames(entry);
  const handedOut = savedPageCookies(entry);
  return {
    method: request.method.toUpperCase(),
    url: request.url,
    headers: joinRepeated(
      (request.headers ?? []).map(({ name, value }) => ({ name, value }))
    ),
    body: requestBody(request.postData),
    status,
    responseBody: decodeContent(response?.content),
    // Chrome drops the body when the page moves on at once, so no value can be taken from it.
    bodyLost:
      typeof response?.content?.text !== "string" &&
      !NO_BODY_STATUSES.has(status) &&
      request.method.toUpperCase() !== "HEAD",
    setCookies: set,
    ...(ended.length === 0 ? {} : { endedCookies: ended }),
    ...(handedOut.length === 0 ? {} : { pageCookies: handedOut }),
    leftOut: leftOutReason(entry),
  };
};

export const toSteps = (entries: unknown[], origins: string[] = []): Step[] => {
  const kept = selectEntries(entries, origins);
  const handedOut = pageCookiesOf(entries, kept);
  return kept.map((entry, index) =>
    withPageCookies(
      entryToStep(entry),
      expected(handedOut[index], "the cookies before a call")
    )
  );
};

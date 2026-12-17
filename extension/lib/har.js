// Pure: turns HAR entries (as delivered by chrome.devtools.network, with the
// response body stored in response.content.text) into the steps the correlator
// and generators work on. No chrome.* calls here.

const API_RESOURCE_TYPES = ['fetch', 'xhr'];

export function originOf(url) {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

// "app.example.com/feed" or "localhost:3000", as a person types it or the address bar shows it: a
// scheme is added. A single word is not taken for an address.
const BARE_ADDRESS = /^(localhost|[^/:@]+\.[^/:@]+)(:\d+)?(\/|$)/i;
const LOCAL_ADDRESS = /^(localhost|127\.)/i;
const withScheme = (item) => (BARE_ADDRESS.test(item) ? `${LOCAL_ADDRESS.test(item) ? 'http' : 'https'}://${item}` : item);

/** Splits "https://a.test, localhost:3000" into origins. Unparseable items are returned in `invalid`. */
export function parseOrigins(text) {
  const items = text.split(/[\s,]+/).filter(Boolean);
  const parsed = items.map((item) => ({ item, origin: originOf(withScheme(item)) }));
  const isUsable = ({ origin }) => origin !== null && origin !== 'null';
  return {
    origins: [...new Set(parsed.filter(isUsable).map(({ origin }) => origin))],
    invalid: parsed.filter((entry) => !isUsable(entry)).map(({ item }) => item),
  };
}

const RSC_TYPE = /^\s*text\/x-component\s*(;|$)/i;
const SERVER_ACTION = 'Next.js Server Action: its id changes with every build and its body is in a format private to React';
// A page fetch returns a rendered page for the router, not API data.
const PAGE_FETCH = 'Next.js page fetch (?_rsc=): it returns a rendered page, not API data, and its key changes with every build';
const RSC_ANSWER = 'its answer is text/x-component, a format private to React, so no later step can use it';

/**
 * Why a script cannot replay this entry, or null when it can. Such an entry stays a step, so the
 * panel can show it, and the generators leave it out.
 */
export function leftOutReason(entry) {
  const headers = (entry.request.headers ?? []).map(({ name }) => name.toLowerCase());
  if (headers.includes('next-action')) return SERVER_ACTION;
  const isRsc = RSC_TYPE.test(entry.response?.content?.mimeType ?? '');
  // A JSON API that happens to take an _rsc parameter is an ordinary call.
  if (new URL(entry.request.url).searchParams.has('_rsc') && (isRsc || headers.includes('rsc'))) return PAGE_FETCH;
  return isRsc ? RSC_ANSWER : null;
}

/** True for a fetch/XHR call to one of `origins`. An empty `origins` list means any origin. */
export function isApiEntry(entry, origins = []) {
  const method = entry?.request?.method;
  if (!method || method.toUpperCase() === 'OPTIONS') return false;
  // A page can also fetch data:, blob: and extension URLs. No script can send those.
  if (!/^https?:/i.test(entry.request.url)) return false;
  const origin = originOf(entry.request.url);
  if (origin === null || (origins.length > 0 && !origins.includes(origin))) return false;
  // Chrome tags each entry with _resourceType. If it is ever missing, fall back to "the response is JSON",
  // or the entry is one a script cannot replay, which the panel still has to show.
  if (entry._resourceType) return API_RESOURCE_TYPES.includes(entry._resourceType);
  return /json/i.test(entry.response?.content?.mimeType ?? '') || leftOutReason(entry) !== null;
}

/** When a call was sent, in ms. 0 when the entry does not say. */
export function startedAt(entry) {
  const time = Date.parse(entry.startedDateTime);
  return Number.isNaN(time) ? 0 : time;
}

/** When a call had its whole answer, in ms. */
export const endOf = (entry) => startedAt(entry) + (entry.time ?? 0);

/** The entries that become steps, in the order they were sent. */
export function selectEntries(entries, origins = []) {
  return entries.filter((entry) => isApiEntry(entry, origins)).toSorted((a, b) => startedAt(a) - startedAt(b));
}

/** The addresses whose API calls the filter `origins` hides, as `{ origin, count }`, the most calls first. */
export function hiddenOrigins(entries, origins) {
  const hidden = entries.filter((entry) => isApiEntry(entry) && !isApiEntry(entry, origins)).map((entry) => originOf(entry.request.url));
  return [...new Set(hidden)]
    .map((origin) => ({ origin, count: hidden.filter((other) => other === origin).length }))
    .toSorted((a, b) => b.count - a.count);
}

// The two clocks are rounded to a millisecond, each by itself.
export const CLOCK_SLACK_MS = 2;
const isViaWorker = (entry) => entry.response?._fetchedViaServiceWorker === true;
const bodyText = (entry) => entry.response?.content?.text ?? '';

// True when `sent` is the request a service worker sent to answer the page's call `asked`. The worker's
// copy has no body, or the same one when the worker read it too (to put it into its cache). Another body
// is another call, and an answer from the cache needed no request.
function isWorkerCopy(sent, asked) {
  const same = (read) => read(sent) === read(asked);
  const delay = startedAt(sent) - startedAt(asked);
  return isViaWorker(asked) && asked.response._serviceWorkerResponseSource !== 'cache-storage' && ['', bodyText(asked)].includes(bodyText(sent))
    && !isViaWorker(sent) && !sent.isMerged && !asked.isMerged
    && same(({ request }) => request.method) && same(({ request }) => request.url) && same(({ request }) => request.postData?.text)
    && delay >= -CLOCK_SLACK_MS && delay <= (asked.time ?? 0) + CLOCK_SLACK_MS;
}

/**
 * `entries` with `entry` added. When a site's service worker passes a call on, Chrome delivers it
 * twice, in either order: the page's call, with the response body but not all headers, and the
 * worker's, with the headers and no body. They become one entry, or a replay would send it twice.
 */
export function addEntry(entries, entry) {
  const index = entries.findIndex((other) => isWorkerCopy(entry, other) || isWorkerCopy(other, entry));
  if (index === -1) return [...entries, entry];
  const [asked, sent] = isViaWorker(entry) ? [entry, entries[index]] : [entries[index], entry];
  const merged = { ...sent, isMerged: true, response: { ...sent.response, content: asked.response.content } };
  return entries.with(index, merged);
}

function decodeContent(content) {
  if (typeof content?.text !== 'string') return null;
  if (content.encoding !== 'base64') return content.text;
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(content.text), (char) => char.charCodeAt(0)));
  } catch {
    return null;
  }
}

const FORM_TYPE = /^\s*application\/x-www-form-urlencoded\s*(;|$)/i;

// ponytail: a form body with no text is rebuilt from params taken as decoded values, as the HAR
// spec has them. Chrome's params are still percent-encoded, but Chrome always sends the text too.
function requestBody(postData) {
  if (typeof postData?.text === 'string') return postData.text;
  const params = Array.isArray(postData?.params) ? postData.params : [];
  if (params.length === 0 || !FORM_TYPE.test(postData.mimeType ?? '')) return null;
  return new URLSearchParams(params.map(({ name, value }) => [name ?? '', value ?? ''])).toString();
}

// One Set-Cookie line -> its cookie, with `expires` as a time in ms (NaN when the cookie has none).
function parseSetCookie(line, now) {
  const [pair, ...attributes] = line.split(';').map((part) => part.trim());
  const attribute = (wanted) => attributes.find((item) => item.toLowerCase().startsWith(`${wanted}=`))?.slice(wanted.length + 1);
  const maxAge = Number(attribute('max-age'));
  const equals = pair.indexOf('=');
  return {
    name: equals === -1 ? '' : pair.slice(0, equals),
    value: pair.slice(equals + 1),
    expires: Number.isNaN(maxAge) ? Date.parse(attribute('expires') ?? '') : now + maxAge * 1000,
  };
}

/** The names of the cookies a response set. A cookie it deleted (empty, or already expired) is not one. */
function setCookieNames(entry) {
  const started = Date.parse(entry.startedDateTime);
  const now = Number.isNaN(started) ? Date.now() : started;
  const recorded = entry.response?.cookies ?? [];
  const cookies = recorded.length > 0
    ? recorded.map(({ name, value, expires }) => ({ name, value, expires: Date.parse(expires ?? '') }))
    : (entry.response?.headers ?? [])
      .filter(({ name }) => name.toLowerCase() === 'set-cookie')
      .flatMap(({ value }) => value.split('\n'))
      .map((line) => parseSetCookie(line, now));
  const live = cookies.filter(({ name, value, expires }) => name && value !== '' && !(expires <= now));
  return [...new Set(live.map(({ name }) => name))];
}

// Statuses whose response has no body. 0 is a call that got no response.
const NO_BODY_STATUSES = [0, 204, 205, 304];

export function entryToStep(entry) {
  const { request, response } = entry;
  const status = response?.status ?? 0;
  return {
    method: request.method.toUpperCase(),
    url: request.url,
    headers: (request.headers ?? []).map(({ name, value }) => ({ name, value })),
    body: requestBody(request.postData),
    status,
    responseBody: decodeContent(response?.content),
    // Chrome drops the body when the page moves on at once, so no value can be taken from it.
    bodyLost: typeof response?.content?.text !== 'string' && !NO_BODY_STATUSES.includes(status) && request.method.toUpperCase() !== 'HEAD',
    setCookies: setCookieNames(entry),
    leftOut: leftOutReason(entry),
  };
}

export function toSteps(entries, origins = []) {
  return selectEntries(entries, origins).map(entryToStep);
}

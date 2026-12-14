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

/** Splits "https://a.test, http://localhost:3000" into origins. Unparseable items are returned in `invalid`. */
export function parseOrigins(text) {
  const items = text.split(/[\s,]+/).filter(Boolean);
  const parsed = items.map((item) => ({ item, origin: originOf(item) }));
  const isUsable = ({ origin }) => origin !== null && origin !== 'null';
  return {
    origins: [...new Set(parsed.filter(isUsable).map(({ origin }) => origin))],
    invalid: parsed.filter((entry) => !isUsable(entry)).map(({ item }) => item),
  };
}

/** True for a fetch/XHR call to one of `origins`. An empty `origins` list means any origin. */
export function isApiEntry(entry, origins = []) {
  const method = entry?.request?.method;
  if (!method || method.toUpperCase() === 'OPTIONS') return false;
  const origin = originOf(entry.request.url);
  if (origin === null || (origins.length > 0 && !origins.includes(origin))) return false;
  // Chrome tags each entry with _resourceType. If it is ever missing, fall back to "the response is JSON".
  if (entry._resourceType) return API_RESOURCE_TYPES.includes(entry._resourceType);
  return /json/i.test(entry.response?.content?.mimeType ?? '');
}

function startedAt(entry) {
  const time = Date.parse(entry.startedDateTime);
  return Number.isNaN(time) ? 0 : time;
}

/** The entries worth replaying, in the order they were sent. */
export function selectEntries(entries, origins = []) {
  return entries.filter((entry) => isApiEntry(entry, origins)).toSorted((a, b) => startedAt(a) - startedAt(b));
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

export function entryToStep(entry) {
  const { request, response } = entry;
  return {
    method: request.method.toUpperCase(),
    url: request.url,
    headers: (request.headers ?? []).map(({ name, value }) => ({ name, value })),
    body: request.postData?.text ?? null,
    status: response?.status ?? 0,
    responseBody: decodeContent(response?.content),
  };
}

export function toSteps(entries, origins = []) {
  return selectEntries(entries, origins).map(entryToStep);
}

// Pure: finds values in later requests that came from earlier responses.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MIN_NUMBER_DIGITS = 6;
const MIN_TOKEN_LENGTH = 12;
const LONG_NUMBER = new RegExp(`^\\d{${MIN_NUMBER_DIGITS},}$`);
const TOKEN_CHARS = new RegExp(`^[A-Za-z0-9_.-]{${MIN_TOKEN_LENGTH},}$`);

/**
 * True for values worth linking: UUIDs, long numbers and opaque tokens.
 * Booleans, small numbers and ordinary words are not id-like, so they never link by chance.
 */
export function isIdLike(value) {
  if (typeof value === 'number') return Number.isInteger(value) && LONG_NUMBER.test(String(value));
  if (typeof value !== 'string') return false;
  if (UUID.test(value) || LONG_NUMBER.test(value)) return true;
  // ponytail: "opaque token" = 12+ url-safe chars with a letter and a digit. A slug like
  // "quarterly-report-2026" passes too; it only links if an earlier response returned exactly
  // that value, and the panel lets the user untick a wrong link. Use entropy scoring if this bites.
  return TOKEN_CHARS.test(value) && /\d/.test(value) && /[A-Za-z]/.test(value);
}

export function parseJson(text) {
  if (typeof text !== 'string' || text === '') return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Every leaf of a JSON value with its path, e.g. [{ value: 'x', path: ['data', 0, 'id'] }]. */
export function leaves(value, path = []) {
  if (Array.isArray(value)) return value.flatMap((item, index) => leaves(item, [...path, index]));
  if (value !== null && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, item]) => leaves(item, [...path, key]));
  }
  return [{ value, path }];
}

function safeDecode(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

// The places in a request where a value from an earlier response can show up.
// `at` is the path-segment index, the query-parameter index, or the JSON path in the body.
function requestValues(step) {
  const url = new URL(step.url);
  const fromPath = url.pathname.split('/').map((segment, index) => ({ where: 'path', at: index, value: safeDecode(segment) }));
  const fromQuery = [...url.searchParams].map(([, value], index) => ({ where: 'query', at: index, value }));
  const body = parseJson(step.body);
  const fromBody = body === undefined ? [] : leaves(body).map(({ value, path }) => ({ where: 'body', at: path, value }));
  return [...fromPath, ...fromQuery, ...fromBody].filter(({ value }) => isIdLike(value));
}

/**
 * Returns `links` (an id-like request value that an earlier response returned) and
 * `unlinked` (an id-like request value no earlier response returned, so it stays hard-coded).
 * When several earlier responses hold the value, the earliest wins: that is the step that created it.
 */
export function correlate(steps) {
  const firstSeen = new Map(); // value as a string -> { fromStep, fromPath, fromType }
  const links = [];
  const unlinked = [];
  steps.forEach((step, index) => {
    for (const { where, at, value } of requestValues(step)) {
      const target = { key: `${index}:${where}:${JSON.stringify(at)}`, toStep: index, where, at, toType: typeof value, value: String(value) };
      const source = firstSeen.get(target.value);
      if (source) links.push({ ...target, ...source });
      else unlinked.push(target);
    }
    for (const { value, path } of leaves(parseJson(step.responseBody))) {
      if (isIdLike(value) && !firstSeen.has(String(value))) {
        firstSeen.set(String(value), { fromStep: index, fromPath: path, fromType: typeof value });
      }
    }
  });
  return { links, unlinked };
}

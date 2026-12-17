// Pure: a recording as the panel holds it, the chain it gives, and the HAR file it is saved to and opened from.
// A recording is { entries, origins, untickedLinks, skipFields, refusals, actions, isCleaned }: the HAR entries, the addresses to
// keep (none keeps all), the keys of the links that are unticked, the paths of the response fields the Playwright test
// does not check, the choices for the refusal test (see refusals.js), what was done on the page, and whether its secrets were
// taken out when it was saved.
import { readActions, savedAction, typedSecrets, withRows, withVariables } from './actions.js';
import { generateBrowserTest } from './browser-test.js';
import { correlate } from './correlate.ts';
import { generateBash, generateTypeScript } from './codegen.js';
import { entryToStep, originOf, selectEntries } from './har.js';
import { generatePlaywright } from './playwright.js';
import { removeSecrets } from './redact.js';
import { generateRefusalTest } from './refusal-test.js';
import { NO_CHOICES, hasChoices, readChoices } from './refusals.js';

// The scripts made from the calls. browserTest() below makes the one from the clicks, and refusalTest() the one that asks for what must be refused.
export const GENERATORS = { typescript: generateTypeScript, bash: generateBash, playwright: generatePlaywright };

// The number changes only when an older QADaddy could no longer read the file. A new name in the field does not change it.
const FILE_VERSION = 1;
const NOT_A_HAR = 'This is not a HAR file.';
const TOO_NEW = 'This file was made by a newer QADaddy.';
// The only response headers the engine reads.
const SAVED_RESPONSE_HEADER = /^(content-type|set-cookie)$/i;
// What TextDecoder puts where the bytes are not text.
const NOT_TEXT = '�';

/** The steps of a recording with the entry each one came from, all links, the ticked ones, and the values no earlier response returned. */
export function chainOf({ entries, origins, untickedLinks }) {
  const kept = selectEntries(entries, origins);
  const steps = kept.map(entryToStep);
  const { links, unlinked } = correlate(steps);
  return { kept, steps, links, activeLinks: links.filter(({ key }) => !untickedLinks.includes(key)), unlinked };
}

// ---------- saving ----------

/** The name to save a recording as: the address of its first step, or of its first page when it has no step. */
export function fileName(recording) {
  const [first] = chainOf(recording).steps;
  const { host } = new URL(first?.url ?? recording.actions[0].page);
  return `${host.replaceAll(':', '-') || 'recording'}.har.json`;
}

// The text of a response as the engine reads it, or undefined when Chrome did not deliver it.
// Binary data is left out: no step can take a value from it, and it cannot be searched for secrets.
function savedText(entry, step) {
  if (typeof entry.response?.content?.text !== 'string') return undefined;
  const text = step.responseBody ?? '';
  return entry.response.content.encoding === 'base64' && text.includes(NOT_TEXT) ? '' : text;
}

const plainHeaders = (headers) => (headers ?? []).map(({ name, value }) => ({ name, value }));

// A cookie of `response.cookies` as a Set-Cookie line.
function cookieLine({ name, value, path, expires }) {
  const time = Date.parse(expires ?? '');
  return [`${name}=${value}`, ...(path ? [`Path=${path}`] : []), ...(Number.isNaN(time) ? [] : [`Expires=${new Date(time).toUTCString()}`])].join('; ');
}

// Chrome gives the cookies a response set twice, as headers and as a list. A HAR of another tool can have the list only.
function savedResponseHeaders(response) {
  const headers = plainHeaders(response?.headers).filter(({ name }) => SAVED_RESPONSE_HEADER.test(name));
  if (headers.some(({ name }) => /^set-cookie$/i.test(name))) return headers;
  return [...headers, ...(response?.cookies ?? []).map((cookie) => ({ name: 'Set-Cookie', value: cookieLine(cookie) }))];
}

// One entry with every field HAR 1.2 asks for and nothing else Chrome recorded. Field by field on purpose:
// a field that is not named here cannot carry a secret into the file.
function savedEntry(entry) {
  const { request, response } = entry;
  const step = entryToStep(entry);
  const { origin, pathname, search } = new URL(request.url);
  const text = savedText(entry, step);
  const time = entry.time ?? 0;
  return {
    ...(entry._resourceType ? { _resourceType: entry._resourceType } : {}),
    startedDateTime: entry.startedDateTime ?? '',
    time,
    request: {
      method: request.method,
      url: `${origin}${pathname}${search}`,
      httpVersion: request.httpVersion ?? '',
      headers: plainHeaders(request.headers),
      queryString: [],
      cookies: [], // the Cookie and Set-Cookie headers hold them
      headersSize: -1,
      bodySize: -1,
      ...(step.body === null ? {} : { postData: { mimeType: request.postData.mimeType ?? '', text: step.body } }),
    },
    response: {
      status: step.status,
      statusText: response?.statusText ?? '',
      httpVersion: response?.httpVersion ?? '',
      headers: savedResponseHeaders(response),
      cookies: [],
      content: { size: response?.content?.size ?? 0, mimeType: response?.content?.mimeType ?? '', ...(text === undefined ? {} : { text }) },
      redirectURL: '',
      headersSize: -1,
      bodySize: -1,
    },
    cache: {},
    timings: { send: 0, wait: time, receive: 0 },
  };
}

const withQueryString = (entry) => ({
  ...entry,
  request: { ...entry.request, queryString: [...new URL(entry.request.url).searchParams].map(([name, value]) => ({ name, value })) },
});

const playwrightTest = (recording) => {
  const { steps, activeLinks } = chainOf(recording);
  return GENERATORS.playwright(steps, activeLinks, { skipFields: recording.skipFields });
};

/** The entries and the actions of a recording as they are saved, without the secrets unless `redact` is false. `removed` is how many that were. */
function savedParts(recording, redact) {
  const { kept, steps, activeLinks } = chainOf(recording);
  const entries = kept.map(savedEntry);
  const named = withVariables(recording.actions ?? [], steps, activeLinks);
  const actions = withRows(named, steps, kept).map(savedAction);
  // A file that was cleaned before is written as it is.
  const typed = typedSecrets(recording.actions ?? [], named);
  if (!redact || recording.isCleaned) return { entries, actions, removed: 0, typed };
  return { ...removeSecrets(entries, actions, typed), typed };
}

/**
 * The browser test of a recording: { text, run, note, checked, calls, needed }, see browser-test.js. It is made from what Save would write,
 * so a secret that the page showed, in the name of a button for example, is not in it, and the saved file gives the same test.
 */
export function browserTest(recording, { redact = true } = {}) {
  const { entries, actions, typed } = savedParts(recording, redact);
  const { kept, steps, activeLinks } = chainOf({ ...recording, entries });
  return generateBrowserTest({ actions, kept, steps, links: activeLinks, skipFields: recording.skipFields, typedSecrets: typed });
}

/** The refusal test of a recording: { text, run, calls, notes, second, needed }, see refusal-test.js. */
export function refusalTest(recording, { redact = true } = {}) {
  const { steps, activeLinks } = chainOf(recording);
  return generateRefusalTest(steps, activeLinks, { redact, choices: recording.refusals });
}

/**
 * The steps of a recording as the text of a HAR file, without the secrets unless `redact` is false.
 * `removed` is the number of secrets taken out. `isSameScript` is false when the file cannot give the script
 * the recording gives, because a step sends a removed secret as it was recorded.
 */
export function toHar(recording, { version, redact = true }) {
  const { entries, actions, removed } = savedParts(recording, redact);
  // A key holds the field names of a body, so only keys the saved steps have are written.
  const keys = new Set(chainOf({ ...recording, entries }).links.map(({ key }) => key));
  const log = {
    version: '1.2',
    creator: { name: 'QADaddy', version },
    entries: entries.map(withQueryString),
    _QADaddy: {
      version: FILE_VERSION,
      secrets: redact || recording.isCleaned ? 'removed' : 'kept',
      origins: recording.origins,
      untickedLinks: recording.untickedLinks.filter((key) => keys.has(key)),
      skipFields: recording.skipFields,
      ...(hasChoices(recording.refusals ?? NO_CHOICES) ? { refusals: recording.refusals } : {}),
      ...(actions.length === 0 ? {} : { actions }),
    },
  };
  const text = `${JSON.stringify({ log }, null, 2)}\n`;
  return { text, removed, isSameScript: playwrightTest(fromHar(text)) === playwrightTest(recording) };
}

// ---------- opening ----------

const isMissingOr = (isRight) => (value) => value === undefined || value === null || isRight(value);
const isText = (value) => typeof value === 'string';
const isListOf = (isItem) => isMissingOr((value) => Array.isArray(value) && value.every(isItem));
const isNamedValues = isListOf((item) => isText(item?.name) && isText(item?.value));

// Only what the engine reads is checked.
const isEntry = (entry) => isText(entry?.request?.method) && isText(entry.request.url) && originOf(entry.request.url) !== null
  && isNamedValues(entry.request.headers) && isNamedValues(entry.response?.headers) && isNamedValues(entry.response?.cookies);

const textsOf = (value) => (Array.isArray(value) ? value.filter(isText) : []);

function parseHar(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(NOT_A_HAR);
  }
}

/** The recording in the text of a HAR file, QADaddy's own or another one. Throws an Error with a message for the user when it cannot be opened. */
export function fromHar(text) {
  const log = parseHar(text)?.log;
  const field = log?._QADaddy ?? {};
  if (field.version > FILE_VERSION) throw new Error(TOO_NEW);
  if (!Array.isArray(log?.entries) || !log.entries.every(isEntry)) throw new Error(NOT_A_HAR);
  return {
    entries: log.entries, origins: textsOf(field.origins), untickedLinks: textsOf(field.untickedLinks), skipFields: textsOf(field.skipFields),
    refusals: readChoices(field.refusals),
    actions: readActions(field.actions), isCleaned: field.secrets === 'removed',
  };
}

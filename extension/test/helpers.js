import { readFileSync } from 'node:fs';
import { toSteps } from '../lib/har.js';

export const DEMO_ORIGIN = 'http://localhost:3000';

const loadFixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')).log.entries;

/** HAR entries recorded from the demo page: create clock -> create room -> add clock to room, plus noise. */
export const loadEntries = () => loadFixture('clock-room-chain.har.json');

export const loadSteps = () => toSteps(loadEntries(), [DEMO_ORIGIN]);

/**
 * HAR entries recorded on demo/ (the Next.js site) by demo/tests/record-fixture.mjs:
 * sign in -> create clock -> create room -> add clock to room, plus noise.
 */
export const loadDemoEntries = () => loadFixture('demo-signin-chain.har.json');

export const loadDemoSteps = () => toSteps(loadDemoEntries(), [DEMO_ORIGIN]);

/**
 * HAR entries recorded on demo/ after it began asking for a CSRF token on writes: the same chain,
 * plus GET /api/csrf, whose token each write sends back in the X-CSRF-Token header.
 */
export const loadCsrfEntries = () => loadFixture('demo-csrf-chain.har.json');

export const loadCsrfSteps = () => toSteps(loadCsrfEntries(), [DEMO_ORIGIN]);

/**
 * HAR entries recorded on demo/ after it got API keys: sign in -> create a key -> tick "use this key"
 * -> create clock -> create room -> add clock to room. From the tick on, the page sends the key in
 * X-Api-Key and no cookie.
 */
export const loadApiKeyEntries = () => loadFixture('demo-api-key-chain.har.json');

export const loadApiKeySteps = () => toSteps(loadApiKeyEntries(), [DEMO_ORIGIN]);

/**
 * HAR entries recorded on demo/ after a room could be shared: sign in -> create clock -> create room
 * -> add clock to room -> create an invite to the room -> read the invite by its id -> revoke it.
 * Four ids deep: the invite's id comes from a call that itself needed the room's id.
 */
export const loadShareEntries = () => loadFixture('demo-share-chain.har.json');

export const loadShareSteps = () => toSteps(loadShareEntries(), [DEMO_ORIGIN]);

/**
 * HAR entries recorded on demo/ after a room could be renamed: sign in -> create clock -> create room
 * -> rename the room -> add clock to room. The rename is a Next.js Server Action, not a JSON call.
 */
export const loadActionEntries = () => loadFixture('demo-action-chain.har.json');

export const loadActionSteps = () => toSteps(loadActionEntries(), [DEMO_ORIGIN]);

export const sendsApiKey = (step) => step.headers.some(({ name }) => name.toLowerCase() === 'x-api-key');

/** Only the calls made with the key, as if recording had started after the key was created. */
export const loadKeyOnlySteps = () => loadApiKeySteps().filter(sendsApiKey);

const pathOf = (step) => new URL(step.url).pathname;

export const isSignIn = (step) => step.method === 'POST' && pathOf(step) === '/api/auth/sign-in/email';

export const isKeyCreate = (step) => step.method === 'POST' && pathOf(step) === '/api/auth/api-key/create';

/** The three writes of the demo/ recording, without the sign-in and the list refreshes. */
export const isDemoWrite = (step) => step.method === 'POST' && !pathOf(step).startsWith('/api/auth/');

export const loadDemoWriteSteps = () => loadDemoSteps().filter(isDemoWrite);

/** The recording with the CSRF token as if it had started after the sign-in: the token call is in it, the sign-in is not. */
export const loadCsrfSessionSteps = () => loadCsrfSteps().filter((step) => !isSignIn(step));

/** The three writes of the recording with the CSRF token, without the sign-in, the token call and the list refreshes. */
export const loadCsrfWriteSteps = () => loadCsrfSteps().filter(isDemoWrite);

/** The three writes only, without the page's list refreshes. */
export const loadWriteSteps = () => loadSteps().filter((step) => step.method === 'POST');

export const responseId = (step) => JSON.parse(step.responseBody).data.id;

/** A minimal step for hand-built cases. */
export function makeStep({ method = 'GET', url, body = null, response = null, headers = [] }) {
  return {
    method,
    url,
    headers,
    body: body === null ? null : JSON.stringify(body),
    status: 200,
    responseBody: response === null ? null : JSON.stringify(response),
  };
}

const asHeaders = (headers) => Object.entries(headers).map(([name, value]) => ({ name, value }));

/** A HAR entry as Chrome delivers it, for hand-built cases. `body` and `response` are JSON values, or text that is used as it is. */
export function harEntry({ method = 'GET', url, headers = {}, body, type = 'application/json', status = 200, response = {}, responseHeaders = {}, second = 0, resourceType = 'fetch', ...content }) {
  const asText = (value) => (typeof value === 'string' ? value : JSON.stringify(value));
  return {
    _resourceType: resourceType,
    startedDateTime: new Date(Date.UTC(2026, 11, 14, 18, 0, second)).toISOString(),
    time: 5,
    request: {
      method,
      url,
      headers: asHeaders({ ...(body === undefined ? {} : { 'Content-Type': type }), ...headers }),
      ...(body === undefined ? {} : { postData: { mimeType: type, text: asText(body) } }),
    },
    response: { status, headers: asHeaders(responseHeaders), content: { mimeType: 'application/json', text: asText(response), ...content } },
  };
}

/** An unsigned JWT with these claims. */
export const jwt = (claims) => [{ alg: 'none', typ: 'JWT' }, claims].map((part) => Buffer.from(JSON.stringify(part)).toString('base64url')).join('.') + '.c2lnbmF0dXJl';

/** The steps with this value in their Authorization header. */
export const withToken = (steps, value) =>
  steps.map((step) => ({ ...step, headers: step.headers.map((header) => (/^authorization$/i.test(header.name) ? { ...header, value } : header)) }));

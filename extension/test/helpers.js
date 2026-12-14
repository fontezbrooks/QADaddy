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

const pathOf = (step) => new URL(step.url).pathname;

export const isSignIn = (step) => step.method === 'POST' && pathOf(step) === '/api/auth/sign-in/email';

/** The three writes of the demo/ recording, without the sign-in and the list refreshes. */
const isDemoWrite = (step) => step.method === 'POST' && !pathOf(step).startsWith('/api/auth/');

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

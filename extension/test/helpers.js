import { readFileSync } from 'node:fs';
import { toSteps } from '../lib/har.js';

export const DEMO_ORIGIN = 'http://localhost:3000';

const fixtureUrl = new URL('./fixtures/clock-room-chain.har.json', import.meta.url);

/** HAR entries recorded from the demo page: create clock -> create room -> add clock to room, plus noise. */
export const loadEntries = () => JSON.parse(readFileSync(fixtureUrl, 'utf8')).log.entries;

export const loadSteps = () => toSteps(loadEntries(), [DEMO_ORIGIN]);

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

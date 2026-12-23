// What the tests of the panel share: a stand-in for Chrome's DevTools, and calls to give it.

import type { Entry, NamedValue } from "../../extension/lib/types.ts";

export const ORIGIN = "http://localhost:3000";

// What panel.ts uses of chrome.devtools: the listener it adds is kept, so the test can call it. getHAR() answers window.__earlier, the calls the page made before Start.
export const FAKE_CHROME = `
  window.chrome = { runtime: { getManifest: () => ({ version: '0.1.0' }) }, devtools: {
    network: { onRequestFinished: { addListener: (listener) => { window.__deliver = listener; }, removeListener: () => {} }, getHAR: (done) => done(window.__earlier ?? { pages: [], entries: [] }) },
    inspectedWindow: { eval: (_expression, done) => done(${JSON.stringify(ORIGIN)}) },
  } };
`;

interface Told {
  headers?: NamedValue[];
  mimeType?: string;
  text?: string;
}
export const entry = (
  method: string,
  path: string,
  { headers = [], mimeType = "application/json", text = "{}" }: Told = {},
  second = 0
) => ({
  _resourceType: "fetch",
  startedDateTime: `2026-12-14T18:00:${String(second).padStart(2, "0")}.000Z`,
  request: { method, url: `${ORIGIN}${path}`, headers },
  response: { status: 200, content: { mimeType, text } },
});

// ---------- a page whose API is on another address ----------

export const API = "https://member-api.example.com";
export const STATS = "https://stats.example.net";
export const at = (origin: string, item: Entry): Entry => ({
  ...item,
  request: { ...item.request, url: item.request.url.replace(ORIGIN, origin) },
});
// What the panel gets from a real web app: the filter holds the page's address, and no call goes there.
export const ELSEWHERE = [
  at(API, entry("POST", "/posts", { text: '{"id":"post-77aa01bc9"}' }, 1)),
  at(STATS, entry("POST", "/collect", {}, 2)),
  at(API, entry("GET", "/posts/post-77aa01bc9", {}, 3)),
];

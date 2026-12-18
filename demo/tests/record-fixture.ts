// Records a fixture for the extension's tests: starts this site on an empty database, opens
// Chromium with the extension loaded and DevTools open, and uses the page while the extension's
// own DevTools page listens with the same chrome.devtools.network calls as extension/panel.ts.
//
//   npm run build && npm run record              the chain with an API key (the default)
//   npm run build && npm run record -- csrf      the chain with the session cookie and the CSRF token
//   npm run build && npm run record -- share     the chain that shares a room, four ids deep
//   npm run build && npm run record -- action    the chain with a Server Action in the middle
//
// api-key -> demo-api-key-chain.har.json: sign in -> open the settings -> create a key -> tick "Use this key" ->
//   create clock -> create room -> add clock to room. From the tick on, the page sends the key
//   and no cookie.
// csrf -> demo-csrf-chain.har.json: sign in -> create clock -> create room -> add clock to room.
//   The page asks for its CSRF token before the first write, so that call is in the recording too.
// share -> demo-share-chain.har.json: the csrf chain, then open "Share this room" -> create an invite ->
//   check it (a read by the invite's id) -> revoke it.
// action -> demo-action-chain.har.json: sign in -> create clock -> create room -> rename the room (a Next.js
//   Server Action, not a JSON call) -> add clock to room.
//
// demo-signin-chain.har.json, next to them, was recorded by this script before the site asked
// for a CSRF token. It is kept as it is: the page can no longer make that recording.
//
// Needs a Chromium that still accepts --load-extension (Playwright's, not branded Chrome):
//   npx playwright-core install chromium      or      CHROMIUM=/path/to/chromium npm run record
// A browser window opens: an extension's DevTools page does not load in headless mode.

import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright-core";
import type { BrowserContext, Page } from "playwright-core";

import type { Entry } from "../../extension/lib/types.ts";
import {
  get,
  isEntry,
  listOf,
  parse,
  stringOf as textOf,
  there,
} from "../../extension/test/helpers.ts";
import { itemsOf } from "./reading.ts";
import { freePort, start } from "./site.ts";

const EXTENSION_DIR = fileURLToPath(
  new URL("../../dist/extension", import.meta.url)
);
const CHAINS: Record<string, string> = {
  "api-key": "demo-api-key-chain.har.json",
  csrf: "demo-csrf-chain.har.json",
  share: "demo-share-chain.har.json",
  action: "demo-action-chain.har.json",
};
const KEY_CHAIN = "api-key";
const SHARE_CHAIN = "share";
const ACTION_CHAIN = "action";
const chain = process.argv[2] ?? KEY_CHAIN;
if (!Object.hasOwn(CHAINS, chain)) {
  throw new Error(
    `Unknown chain "${chain}". Use one of: ${Object.keys(CHAINS).join(", ")}.`
  );
}
const FIXTURE = fileURLToPath(
  new URL(
    `../../extension/test/fixtures/${there(CHAINS[chain], "a chain")}`,
    import.meta.url
  )
);
// The fixture is written as if recorded here, so it does not change with the port of the day.
const FIXTURE_ORIGIN = "http://localhost:3000";
const API_RESOURCE_TYPES = new Set(["fetch", "xhr"]);
const NOISE_RESOURCE_TYPES = ["document", "script", "stylesheet"];
// The seeded user's password. Local test credentials, printed in the README; not a secret.
const DEMO_PASSWORD = "demo-password";
const DEVTOOLS_TIMEOUT_MS = 15_000;
// lets the last list refreshes finish and reach the extension
const SETTLE_MS = 2000;
const POLL_MS = 200;

interface DevToolsClient {
  send: (
    method: string,
    params?: object,
    sessionId?: string
  ) => Promise<unknown>;
  close: () => void;
}

/** A minimal DevTools-protocol client over the browser's WebSocket. */
const connect = async (port: number): Promise<DevToolsClient> => {
  const versionResponse = await fetch(`http://127.0.0.1:${port}/json/version`);
  const version: unknown = await versionResponse.json();
  const socket = new WebSocket(
    textOf(get(version, "webSocketDebuggerUrl"), "the address of the browser")
  );
  await Promise.race([once(socket, "open"), once(socket, "error")]);
  if (socket.readyState !== WebSocket.OPEN) {
    throw new Error("Could not connect to the browser");
  }
  const answers = new EventTarget();
  let lastId = 0;
  socket.addEventListener("message", ({ data }) => {
    const message = parse(String(data));
    answers.dispatchEvent(
      new CustomEvent(`answer ${get(message, "id")}`, { detail: message })
    );
  });
  const send = async (
    method: string,
    params: object = {},
    sessionId?: string
  ): Promise<unknown> => {
    lastId += 1;
    const id = lastId;
    const answered = once(answers, `answer ${id}`);
    socket.send(JSON.stringify({ id, method, params, sessionId }));
    const [event]: unknown[] = await answered;
    const message = get(event, "detail");
    const error = get(message, "error");
    if (error) {
      throw new Error(`${method}: ${get(error, "message")}`);
    }
    return get(message, "result");
  };
  return { send, close: () => socket.close() };
};

/** Attaches to the extension's devtools.html, the page that has chrome.devtools.network. */
const attachToExtension = async (
  browser: DevToolsClient
): Promise<(expression: string) => Promise<unknown>> => {
  const deadline = Date.now() + DEVTOOLS_TIMEOUT_MS;
  for (;;) {
    const targets = listOf(
      get(
        await browser.send("Target.getTargets", { filter: [{}] }),
        "targetInfos"
      ),
      "the pages of the browser"
    );
    const target = targets.find((one) => {
      const url = textOf(get(one, "url"), "an address");
      return (
        url.startsWith("chrome-extension://") && url.endsWith("/devtools.html")
      );
    });
    if (target) {
      const sessionId = textOf(
        get(
          await browser.send("Target.attachToTarget", {
            targetId: get(target, "targetId"),
            flatten: true,
          }),
          "sessionId"
        ),
        "the session"
      );
      return async (expression) => {
        const answer = await browser.send(
          "Runtime.evaluate",
          { expression, returnByValue: true, awaitPromise: true },
          sessionId
        );
        const thrown = get(answer, "exceptionDetails");
        if (thrown) {
          throw new Error(`The extension page threw: ${get(thrown, "text")}`);
        }
        return get(answer, "result", "value");
      };
    }
    if (Date.now() > deadline) {
      throw new Error(
        "The extension did not load in DevTools. Is CHROMIUM a build that accepts --load-extension?"
      );
    }
    await sleep(POLL_MS);
  }
};

// The same listener as onRequestFinished in extension/panel.ts, keeping every entry.
const LISTEN = `
  window.__entries = [];
  chrome.devtools.network.onRequestFinished.addListener((request) => {
    request.getContent((text, encoding) => {
      window.__entries.push({
        _resourceType: request._resourceType,
        startedDateTime: request.startedDateTime,
        time: request.time,
        request: request.request,
        response: { ...request.response, content: { ...request.response.content, text: text ?? undefined, encoding: encoding || undefined } },
      });
    });
  });
`;

/** Opens the settings, creates a key there and ticks "Use this key". Returns the key. */
const switchToKey = async (page: Page): Promise<string> => {
  await page.click('summary:has-text("API keys")');
  await page.fill('input[placeholder="Replay script"]', "Replay script");
  await page.click('button:has-text("Create key")');
  const key = textOf(await page.textContent("code.key"), "the key");
  await page.check('label:has-text("Use this key") input');
  await page.waitForSelector("text=This page now calls the API with the key");
  return key;
};

/** Shares the one room on the page: makes an invite, reads it by its id, then revokes it. */
const shareRoom = async (page: Page): Promise<void> => {
  await page.click('summary:has-text("Share this room")');
  await page.waitForSelector("text=No invites yet.");
  await page.click('button:has-text("Create invite")');
  await page.waitForSelector("text=Created an invite to Boardroom");
  await page.click('button:text-is("Check")');
  await page.waitForSelector("text=Checked an invite to Boardroom");
  await page.click('button:text-is("Revoke")');
  await page.waitForSelector("text=Revoked an invite to Boardroom");
};

/** Renames the one room on the page with the form that calls a Server Action. */
const renameRoom = async (page: Page): Promise<void> => {
  await page.click('summary:has-text("Rename this room")');
  await page.fill(".rename input[name=name]", "Main boardroom");
  await page.click('button:has-text("Rename room")');
  await page.waitForSelector('h3:has-text("Main boardroom")');
};

/** Returns the API key the page made, or null for a chain without one. */
const workOnPage = async (page: Page, base: string): Promise<string | null> => {
  await page.goto(`${base}/`);
  await page.waitForURL("**/sign-in");
  await page.fill("input[name=password]", DEMO_PASSWORD);
  await page.click('button:has-text("Sign in")');
  await page.waitForSelector('h1:has-text("Assets and Rooms")');
  const key = chain === KEY_CHAIN ? await switchToKey(page) : null;
  await page.fill('input[placeholder="Lobby clock"]', "Lobby clock");
  await page.click('button:has-text("Create asset")');
  await page.waitForSelector('.card:has-text("Lobby clock")');
  await page.fill('input[placeholder="Boardroom"]', "Boardroom");
  await page.click('button:has-text("Create room")');
  await page.waitForSelector('h3:has-text("Boardroom")');
  if (chain === ACTION_CHAIN) {
    await renameRoom(page);
  }
  await page.click('button:text-is("Add")');
  await page.waitForSelector("text=Added to ");
  if (chain === SHARE_CHAIN) {
    await shareRoom(page);
  }
  await sleep(SETTLE_MS);
  return key;
};

/**
 * Revokes the recorded API key and ends the recorded session, so the key and the cookie in the
 * fixture open nothing. Throws if either still does.
 */
const endAccess = async (
  context: BrowserContext,
  base: string,
  key: string | null
): Promise<void> => {
  const kept = await context.cookies(base);
  const cookie = kept.map(({ name, value }) => `${name}=${value}`).join("; ");
  const post = (path: string, body: object) =>
    fetch(`${base}/api/auth${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: base,
        Cookie: cookie,
      },
      body: JSON.stringify(body),
    });
  if (key !== null) {
    const keysResponse = await fetch(`${base}/api/auth/api-key/list`, {
      headers: { Cookie: cookie },
    });
    const apiKeys = itemsOf(get(await keysResponse.json(), "apiKeys"));
    for (const { id } of apiKeys) {
      await post("/api-key/delete", { keyId: id });
    }
    const { status } = await fetch(`${base}/api/assets`, {
      headers: { "X-Api-Key": key },
    });
    if (status !== 401) {
      throw new Error(
        `The recorded API key is still good (check ${status}); nothing written.`
      );
    }
  }
  const signOut = await post("/sign-out", {});
  const check = await fetch(`${base}/api/assets`, {
    headers: { Cookie: cookie },
  });
  if (!signOut.ok || check.status !== 401) {
    throw new Error(
      `The recorded session is still live (sign-out ${signOut.status}, check ${check.status}); nothing written.`
    );
  }
};

const withoutBody = (entry: Entry): Entry => ({
  ...entry,
  response: {
    ...entry.response,
    content: {
      ...entry.response?.content,
      text: undefined,
      encoding: undefined,
    },
  },
});

const startOf = (entry: Entry): number =>
  Date.parse(there(entry.startedDateTime, "the start of a call"));

/** Every fetch/XHR entry with its body, plus one document, one script and one stylesheet as noise, without theirs. */
const trim = (entries: Entry[]): Entry[] => {
  const noise = NOISE_RESOURCE_TYPES.flatMap(
    (type) => entries.find((entry) => entry._resourceType === type) ?? []
  ).map(withoutBody);
  const api = entries.filter((entry) =>
    API_RESOURCE_TYPES.has(String(entry._resourceType))
  );
  return [...noise, ...api].toSorted((a, b) => startOf(a) - startOf(b));
};

/** Text replace: the origin is in URLs, its host in the Host header, its hostname in each cookie's domain. */
const moveOrigin = (text: string, from: URL, to: URL): string =>
  text
    .replaceAll(from.origin, to.origin)
    .replaceAll(from.host, to.host)
    .replaceAll(from.hostname, to.hostname);

const record = async (
  base: string,
  executablePath: string
): Promise<Entry[]> => {
  const debugPort = await freePort();
  const profile = mkdtempSync(nodePath.join(tmpdir(), "qadaddy-profile-"));
  const context = await chromium.launchPersistentContext(profile, {
    headless: false,
    executablePath,
    args: [
      `--disable-extensions-except=${EXTENSION_DIR}`,
      `--load-extension=${EXTENSION_DIR}`,
      "--auto-open-devtools-for-tabs",
      `--remote-debugging-port=${debugPort}`,
    ],
  });
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto("about:blank");
    const browser = await connect(debugPort);
    const evaluate = await attachToExtension(browser);
    await evaluate(LISTEN);
    const key = await workOnPage(page, base);
    const entries = parse(
      textOf(
        await evaluate("JSON.stringify(window.__entries)"),
        "the recorded entries"
      )
    );
    if (!Array.isArray(entries) || !entries.every(isEntry)) {
      throw new TypeError("The extension recorded something that is no entry.");
    }
    browser.close();
    await endAccess(context, base, key);
    return entries;
  } finally {
    await context.close();
    rmSync(profile, { recursive: true, force: true });
  }
};

const executablePath = process.env.CHROMIUM ?? chromium.executablePath();
if (!existsSync(executablePath)) {
  throw new Error(
    `No Chromium at ${executablePath}. Run "npx playwright-core install chromium" or set CHROMIUM.`
  );
}
const dir = mkdtempSync(nodePath.join(tmpdir(), "qadaddy-record-"));
const app = await start(nodePath.join(dir, "record.db"));
try {
  const entries = trim(await record(app.base, executablePath));
  const har = JSON.stringify(
    {
      log: {
        version: "1.2",
        creator: { name: "demo/tests/record-fixture.ts", version: "1" },
        entries,
      },
    },
    null,
    2
  );
  writeFileSync(
    FIXTURE,
    `${moveOrigin(har, new URL(app.base), new URL(FIXTURE_ORIGIN))}\n`
  );
  console.log(
    `Wrote ${entries.length} entries to ${FIXTURE}. Check them with "npm test" at the repo root.`
  );
} finally {
  await app.stop();
  rmSync(dir, { recursive: true, force: true });
}

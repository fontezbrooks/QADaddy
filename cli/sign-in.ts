// `qadaddy sign-in`: the person signs in once, in any way the site offers, in a browser window of Playwright, and closes it. Then the
// session of the window is saved, as `npx playwright codegen --save-storage` saves it: when the last page of the context is closed.

import { chainOf } from "../extension/lib/recording.ts";
import type { Recording } from "../extension/lib/types.ts";
import { messageOf } from "./errors.ts";
import type { Address } from "./session.ts";

/** What is used of a page, a context, a browser and Chromium of Playwright. It is the one of the project, so its own types are not here. */
interface Page {
  goto: (url: string) => Promise<unknown>;
  on: (event: "close", listener: () => void) => unknown;
}
interface Context {
  pages: () => unknown[];
  newPage: () => Promise<Page>;
  on: (event: "page", listener: (page: Page) => void) => unknown;
  storageState: () => Promise<unknown>;
}
interface Browser {
  newContext: () => Promise<Context>;
  on: (event: "disconnected", listener: () => void) => unknown;
  close: () => Promise<void>;
}
export interface Chromium {
  executablePath: () => string;
  launch: (options?: { headless: boolean }) => Promise<Browser>;
}

const ENDING_SLASHES = /\/+$/u;

const QUIT =
  "The browser was quit before its window was closed, so nothing was saved. Close the window, not the browser.";

/**
 * The page to sign in at: the one of the first recorded click, or else the first address that is sent to. Its origin is the one of the run:
 * BASE_URL, BASE_URL_2 and so on move it, as they move the calls. `addresses` are all of the plan, also a page that gets no call itself.
 */
export const firstPage = (
  recording: Recording,
  addresses: Address[],
  env: NodeJS.ProcessEnv
): string => {
  const [action] = recording.actions;
  const step = chainOf(recording).steps.find(({ leftOut }) => !leftOut);
  const page = action?.page ?? (step ? new URL(step.url).origin : undefined);
  if (page === undefined) {
    throw new Error("There is no page in this file to sign in at.");
  }
  const url = new URL(page);
  const base = addresses.find(({ origin }) => origin === url.origin);
  const moved = base === undefined ? undefined : env[base.name];
  // BASE_URL and then the recorded path, as the scripts join them, so a base under a path keeps it. Its own slash at the end is dropped.
  return moved
    ? new URL(
        `${moved.replace(ENDING_SLASHES, "")}${url.pathname}${url.search}${url.hash}`
      ).href
    : url.href;
};

// The query and the fragment of an address, which can hold a token or a code. They end only where the address ends: an address that URL
// made has no blank in it.
const QUERY = /(?<address>https?:\/\/[^\s?#]*)[?#]\S*/gu;
// A user name and password in front of the host. URL writes a "/", "?", "#" or "@" in them as %2F, %3F, %23 and %40.
const CREDENTIALS = /(?<scheme>https?:\/\/)[^\s/?#@]*@/gu;

/** The text with each address in it cut to its origin and path, so that what is said shows no secret of them. */
export const shownAddresses = (text: string): string =>
  text.replaceAll(QUERY, "$<address>").replaceAll(CREDENTIALS, "$<scheme>");

/** Whether `run` sends the saved session for the recording: only where its script would send the recorded cookie. */
export const usesSession = (addresses: Address[]): boolean =>
  addresses.some(({ cookie }) => cookie !== null);

/** Opens a window at the page and gives the storageState of its context once the person closed it. Closes the browser in any case. */
export const signIn = async (
  chromium: Chromium,
  page: string
): Promise<unknown> => {
  const browser = await chromium.launch({ headless: false });
  try {
    const context = await browser.newContext();
    // oxlint-disable-next-line promise/avoid-new -- the end is told by events of Playwright, and no function of it gives a promise for it
    const saved = new Promise<unknown>((resolve, reject) => {
      browser.on("disconnected", () => reject(new Error(QUIT)));
      // A sign-in can open a window of its own, so the state is taken when the last one is closed.
      context.on("page", (opened) => {
        opened.on("close", () => {
          if (context.pages().length === 0) {
            resolve(context.storageState());
          }
        });
      });
    });
    // When the page cannot be opened, closing the browser rejects this one too, and nobody waits for it any more.
    saved.catch(() => null);
    const window = await context.newPage();
    try {
      await window.goto(page);
    } catch (error) {
      const why = messageOf(error).split("\n")[0] ?? "";
      throw new Error(shownAddresses(`${page} could not be opened: ${why}`), {
        cause: error,
      });
    }
    return await saved;
  } finally {
    await browser.close();
  }
};

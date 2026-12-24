// What the panel takes of Chrome's network: a finished call with its answer, and the calls the open page made before Start. Which of them
// are kept is decided in lib/har.ts. Of the page loads it takes only a form sign-in, with the page load of its address that it took a value from.

import { isObject } from "./lib/correlate.ts";
import {
  isApiEntry,
  isFormSignIn,
  isPageLoad,
  loadedBefore,
  originOf,
  sourcePage,
} from "./lib/har.ts";
import type { Entry } from "./lib/types.ts";

type Keep = (entry: Entry) => void;

/** What the panel reads of a call that Chrome hands over (chrome.devtools.network.Request): its entry, and its answer through getContent. */
export type Finished = Pick<
  chrome.devtools.network.Request,
  "_resourceType" | "startedDateTime" | "time" | "request" | "response"
> & {
  getContent: (give: (text: string | null, encoding: string) => void) => void;
};

// The last page loads of each address, with their HTML, the newest last. They are handed over only with a form sign-in of that address,
// which may have sent a value of one (a token in a hidden field, a cookie): sourcePage of lib/har.ts picks it. Frames load pages too, so
// more than one is held, and no more than HELD_PAGES.
const HELD_PAGES = 5;
const heldPages = new Map<string, Entry[]>();

const takePageLoad = (entry: Entry, keep: Keep): void => {
  const origin = originOf(entry.request.url) ?? "";
  const held = heldPages.get(origin) ?? [];
  if (entry.request.method.toUpperCase() === "GET") {
    heldPages.set(origin, [...held, entry].slice(-HELD_PAGES));
    return;
  }
  if (!isFormSignIn(entry)) {
    return;
  }
  heldPages.delete(origin);
  const page = sourcePage(held, entry);
  if (page !== undefined) {
    keep(page);
  }
  keep(entry);
};

// Page loads are handled in the order Chrome finished them, not in the order their answers come back: a form's answer can come before
// that of the page it was sent from. Each takes a place in the line when it finishes, and waits there for the ones before it.
interface Place {
  readonly keep: Keep;
  entry?: Entry;
}
const pagesInLine: Place[] = [];

const handOnInLine = (): void => {
  let [first] = pagesInLine;
  while (first?.entry !== undefined) {
    pagesInLine.shift();
    takePageLoad(first.entry, first.keep);
    [first] = pagesInLine;
  }
};

/** A place in the line for the next page load: the function it returns hands its entry on when the pages before it are handed on. */
const placeInLine = (keep: Keep): Keep => {
  const place: Place = { keep };
  pagesInLine.push(place);
  return (entry) => {
    place.entry = entry;
    handOnInLine();
  };
};

const isWanted = (entry: unknown): entry is Entry => {
  if (!isPageLoad(entry)) {
    return isApiEntry(entry);
  }
  return entry.request.method.toUpperCase() === "GET" || isFormSignIn(entry);
};

/**
 * Hands `keep` the entry of a finished call of the API with its answer, and a form sign-in with the page load before it. Origins are
 * applied when rendering, so the filter can change.
 */
export const takeRequest = (request: Finished, keep: Keep): void => {
  if (!isWanted(request)) {
    return;
  }
  const give = isPageLoad(request) ? placeInLine(keep) : keep;
  const { startedDateTime, time } = request;
  const _resourceType = request._resourceType ?? undefined;
  request.getContent((text, encoding) => {
    give({
      _resourceType,
      startedDateTime,
      time,
      request: request.request,
      response: {
        ...request.response,
        content: {
          ...request.response.content,
          text: text ?? undefined,
          encoding: encoding || undefined,
        },
      },
    });
  });
};

// Chrome's log hands over its entries as calls that can give their answer. One that cannot is kept as it is, without its answer.
const canGiveAnswer = (entry: unknown): entry is Finished =>
  isObject(entry) && typeof entry.getContent === "function";

/** Hands `keep` the calls that the open page made before `since`, above all while it loaded. Chrome's log has them only when DevTools was open then. */
export const takeEarlierCalls = (since: number, keep: Keep): void => {
  chrome.devtools.network.getHAR((log) => {
    for (const entry of loadedBefore(log, since)) {
      if (canGiveAnswer(entry)) {
        takeRequest(entry, keep);
      } else if (isPageLoad(entry)) {
        placeInLine(keep)(entry);
      } else if (isApiEntry(entry)) {
        keep(entry);
      }
    }
  });
};

/**
 * "Reload and record": starts a recording without the calls of the page that is open, then loads that page again, so that the listener
 * records its load from the first call, also when DevTools was opened after the page had loaded. Nothing is reloaded when `start` did not
 * start a recording.
 */
export const reloadAndRecord = (
  start: (withEarlier: boolean) => boolean
): void => {
  if (start(false)) {
    chrome.devtools.inspectedWindow.reload({});
  }
};

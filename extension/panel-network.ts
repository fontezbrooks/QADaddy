// What the panel takes of Chrome's network: a finished call with its answer, and the calls the open page made before Start. Which of them
// are kept is decided in lib/har.ts.

import { isObject } from "./lib/correlate.ts";
import { isApiEntry, loadedBefore } from "./lib/har.ts";
import type { Entry } from "./lib/types.ts";

type Keep = (entry: Entry) => void;

/** What the panel reads of a call that Chrome hands over (chrome.devtools.network.Request): its entry, and its answer through getContent. */
export type Finished = Pick<
  chrome.devtools.network.Request,
  "_resourceType" | "startedDateTime" | "time" | "request" | "response"
> & {
  getContent: (give: (text: string | null, encoding: string) => void) => void;
};

/** Hands `keep` the entry of a finished call of the API with its answer. Origins are applied when rendering, so the filter can change. */
export const takeRequest = (request: Finished, keep: Keep): void => {
  if (!isApiEntry(request)) {
    return;
  }
  const { startedDateTime, time } = request;
  const _resourceType = request._resourceType ?? undefined;
  request.getContent((text, encoding) => {
    keep({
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

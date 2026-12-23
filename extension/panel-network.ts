// What the panel takes of Chrome's network: a finished call with its answer, the load of a page without it (only the cookies it set
// are read), and the calls the open page made before Start. Which of them are kept is decided in lib/har.ts.

import { isObject } from "./lib/correlate.ts";
import { isApiEntry, isPageLoad, loadedBefore } from "./lib/har.ts";
import type { Entry } from "./lib/types.ts";

type Keep = (entry: Entry) => void;

/** Hands `keep` the entry of a finished call, or of the load of a page. Origins are applied when rendering, so the filter can change. */
export const takeRequest = (
  request: chrome.devtools.network.Request,
  keep: Keep
): void => {
  const { startedDateTime, time } = request;
  const _resourceType = request._resourceType ?? undefined;
  if (isPageLoad(request)) {
    keep({
      _resourceType,
      startedDateTime,
      time,
      request: request.request,
      response: { ...request.response, content: {} },
    });
    return;
  }
  if (!isApiEntry(request)) {
    return;
  }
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
const canGiveAnswer = (
  entry: unknown
): entry is chrome.devtools.network.Request =>
  isObject(entry) && typeof entry.getContent === "function";

/** Hands `keep` the calls that the open page made before `since`, above all while it loaded. Chrome's log has them only when DevTools was open then. */
export const takeEarlierCalls = (since: number, keep: Keep): void => {
  chrome.devtools.network.getHAR((log) => {
    for (const entry of loadedBefore(log, since)) {
      if (canGiveAnswer(entry)) {
        takeRequest(entry, keep);
      } else if (isApiEntry(entry) || isPageLoad(entry)) {
        keep(entry);
      }
    }
  });
};

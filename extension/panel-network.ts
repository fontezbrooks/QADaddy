// What the panel takes of Chrome's network: a finished call with its answer, the load of a page and a form that set a cookie without their
// bodies (only the cookies they set are read), and the calls the open page made before Start. Which of them are kept is decided in lib/har.ts.

import { isObject } from "./lib/correlate.ts";
import {
  isApiEntry,
  isCookieForm,
  isPageLoad,
  loadedBefore,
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

const isProof = (entry: unknown): entry is Entry =>
  isPageLoad(entry) || isCookieForm(entry);

// A page load or a form is kept only for the cookies its answer set: without the fields it sent, which can hold a password, and without the page.
const asProof = (entry: Entry): Entry => {
  const { postData: _fields, ...request } = entry.request;
  return { ...entry, request, response: { ...entry.response, content: {} } };
};

/** Hands `keep` the entry of a finished call, or of the load of a page or a form that set a cookie, without their bodies. Origins are applied when rendering, so the filter can change. */
export const takeRequest = (request: Finished, keep: Keep): void => {
  const { startedDateTime, time } = request;
  const _resourceType = request._resourceType ?? undefined;
  if (isProof(request)) {
    keep(
      asProof({
        _resourceType,
        startedDateTime,
        time,
        request: request.request,
        response: { ...request.response, content: {} },
      })
    );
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
const canGiveAnswer = (entry: unknown): entry is Finished =>
  isObject(entry) && typeof entry.getContent === "function";

/** Hands `keep` the calls that the open page made before `since`, above all while it loaded. Chrome's log has them only when DevTools was open then. */
export const takeEarlierCalls = (since: number, keep: Keep): void => {
  chrome.devtools.network.getHAR((log) => {
    for (const entry of loadedBefore(log, since)) {
      if (canGiveAnswer(entry)) {
        takeRequest(entry, keep);
      } else if (isProof(entry)) {
        keep(asProof(entry));
      } else if (isApiEntry(entry)) {
        keep(entry);
      }
    }
  });
};

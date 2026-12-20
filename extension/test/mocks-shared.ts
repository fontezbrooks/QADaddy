// What the tests of the mocks share: a file is written, and asked as Playwright 1.50 to 1.66 asks it.

import { mocksOf } from "../lib/recording.ts";
import type { Entry, Recording } from "../lib/types.ts";
import { entriesIn, stringOf, there } from "./helpers.ts";
import { recordingOf } from "./redact-shared.ts";

export const mocks = (entries: Entry[], more: Partial<Recording> = {}) =>
  mocksOf({ ...recordingOf(entries), ...more });

interface Given {
  status: number | undefined;
  type: string | undefined;
  body: string | undefined;
}

/**
 * What Playwright answers to a call, or null when the file has no answer. Written after HarBackend in playwright-core: the address and the
 * method have to be the same, and the body of a POST when both have one. Without headers to compare, the first entry wins.
 */
export const answerTo = (
  text: string,
  method: string,
  url: string,
  body?: string
): Given | null => {
  const found = entriesIn(text, "the mocks").find(
    ({ request }) =>
      request.url === url &&
      request.method === method &&
      (method !== "POST" ||
        !body ||
        request.postData === undefined ||
        request.postData.text === body)
  );
  if (found === undefined) {
    return null;
  }
  const response = there(found.response, "an answer");
  return {
    status: response.status,
    type: response.headers?.find(
      ({ name }) => name.toLowerCase() === "content-type"
    )?.value,
    body: response.content?.text,
  };
};

/** The body of the answer as JSON. Fails when there is none. */
export const jsonTo = (...asked: Parameters<typeof answerTo>): unknown =>
  JSON.parse(stringOf(there(answerTo(...asked), "an answer").body, "a body"));

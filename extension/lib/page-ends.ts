// Pure: where a browser test looks at a page as a whole, for a picture or for a scan: at the end of each page, when it has come to rest.

import { actionNote } from "./actions.ts";
import { isFrame, isOpen, itemAt } from "./browser-calls.ts";
import { expected } from "./correlate.ts";
import type { Action } from "./types.ts";

/** The end of a page, with its recorded address: before the action at `before`, or after the last one when that is their number. */
export interface PageEnd {
  before: number;
  page: string;
}

/**
 * The ends of the pages of a test, and last of all the end of the test. `leads` are the actions after which the page is another one. A page
 * that moved on by itself has none, because nobody knows when that happens.
 */
export const pageEnds = (actions: Action[], leads: Set<number>): PageEnd[] => {
  const endOfPage = (at: number): number[] => {
    const next = actions.findIndex(
      (action, index) => index > at && !isFrame(action)
    );
    // The test opens the next page itself, so the last action of this one is over.
    const isOpened =
      isOpen(itemAt(actions, next)) &&
      (isOpen(itemAt(actions, at)) || actionNote(actions, next) === "");
    if (isOpened) {
      return [next];
    }
    return isOpen(itemAt(actions, at)) ? [] : [at];
  };
  const last = expected(
    actions.findLast((action) => !isFrame(action)),
    "an action"
  );
  return [
    ...[...leads].flatMap((at) =>
      endOfPage(at).map((before) => ({
        before,
        page: itemAt(actions, at).page,
      }))
    ),
    { before: actions.length, page: last.page },
  ];
};

/** Lines of a helper in the test: the object with this name notes what the page is loading, in `loading` and `changedAt`. */
export const watchLoading = (name: string): string[] => [
  `  const onEnd = (request: Request) => { if (${name}.loading.delete(request)) ${name}.changedAt = Date.now(); };`,
  `  page.on('request', (request) => { ${name}.loading.add(request); ${name}.changedAt = Date.now(); });`,
  "  page.on('requestfinished', onEnd).on('requestfailed', onEnd);",
];
/** Lines of a helper in the test, which knows `loading` by name. They wait until the page has loaded nothing for half a second, but 5 seconds at most. */
export const untilLoaded = (name: string): string[] => [
  "  const begun = Date.now();",
  `  const isLoading = () => loading.size > 0 || Date.now() - Math.max(begun, ${name}.changedAt) < 500;`,
  "  while (isLoading() && Date.now() < begun + 5_000) await new Promise((done) => setTimeout(done, 50));",
];

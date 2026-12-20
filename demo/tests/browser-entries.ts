// Recorded calls and actions of small sites, made by hand for the tests of the browser test.

import type { Accessibility } from "../../extension/lib/browser-accessibility.ts";
import { browserTest } from "../../extension/lib/recording.ts";
import type {
  Entry,
  Locator as Written,
  RecordedAction,
} from "../../extension/lib/types.ts";
import { harEntry } from "../../extension/test/helpers.ts";

// ---------- small sites ----------

export const SITE = "http://localhost:3000";
export const at = (seconds: number): string =>
  new Date(Date.UTC(2026, 11, 14, 18, 0, 0, seconds * 1000)).toISOString();
type More = Omit<
  Parameters<typeof harEntry>[0],
  "method" | "url" | "response"
> & { time?: number };
export const entry = (
  seconds: number,
  method: string,
  path: string,
  response: unknown,
  { time = 5, ...more }: More = {}
): Entry => ({
  ...harEntry({ method, url: `${SITE}${path}`, response, ...more }),
  startedDateTime: at(seconds),
  time,
});
export const role = (kind: string, name: string): Written => ({
  by: "role",
  role: kind,
  name,
});
/** An action `seconds` after the start, with the fields `more`. testOf() takes it only when it is a whole one. */
export const action = <
  Kind extends RecordedAction["kind"],
  Fields extends object,
>(
  kind: Kind,
  seconds: number,
  more: Fields
) => ({ kind, at: at(seconds), page: `${SITE}/sign-in`, ...more });
export const click = (seconds: number, name: string) =>
  action("click", seconds, {
    element: { tag: "button", name },
    locator: role("button", name),
  });
export const testOf = (
  entries: Entry[],
  actions: RecordedAction[],
  isVisual = false,
  accessibility?: Accessibility
): string =>
  browserTest(
    {
      entries,
      actions: [action("open", 0, {}), ...actions],
      origins: [],
      untickedLinks: [],
      skipFields: [],
      uniqueValues: [],
      cleanUp: [],
      refusals: { statuses: {}, openCalls: [] },
      isCleaned: false,
    },
    { isVisual, accessibility }
  ).text;

export const ID = "0b1c2d3e-aaaa-4bbb-8ccc-1234567890ab";
export const NEW_ID = "9f8e7d6c-bbbb-4ccc-9ddd-ba0987654321";

// ---------- calls that come earlier or later than in the recording ----------

// A page that loads its lists one second after it opens, by GET and by a POST that only reads, and sends two calls on timers.
export const OLD = { id: ID, name: "Old" };
export const NEW = { id: NEW_ID, name: "New" };

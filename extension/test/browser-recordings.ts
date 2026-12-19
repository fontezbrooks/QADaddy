// The recordings from which the browser tests are made, and how such a test is read, for browser-test.test.ts and browser-test-records.test.ts.

import { addEvents } from "../lib/actions.ts";
import { browserTest } from "../lib/recording.ts";
import type { Entry, Recording } from "../lib/types.ts";
import { harEntry, parse, there } from "./helpers.ts";

export const SITE = "http://localhost:3000";
export const API = "https://api.test";
export const VERSION = "0.1.0";
export const ID = "e2fe888e-b0ad-48c1-b6a4-d3d28369bea6";
export const OTHER_ID = "0b1c2d3e-aaaa-4bbb-8ccc-1234567890ab";
export const SIGNED_OUT =
  "This browser test starts signed out. Record from the sign-in page.";

/** The time `seconds` after the start of the recording. */
export const at = (seconds: number): string =>
  new Date(
    Date.UTC(2026, 11, 14, 18, 0, 0, Math.round(seconds * 1000))
  ).toISOString();
export const role = (name: string, kind = "button") => ({
  by: "role",
  role: kind,
  name,
});
export type More = Record<string, unknown>;
export const event = <K extends string, M extends More>(
  kind: K,
  seconds: number,
  more: M
) => ({ kind, at: at(seconds), page: `${SITE}/`, ...more });
export const open = (seconds: number, page = `${SITE}/`, more: More = {}) =>
  event("open", seconds, { page, ...more });
export const click = (seconds: number, name: string, more: More = {}) =>
  event("click", seconds, {
    element: { tag: "button", name },
    ref: `click:${name}`,
    locator: role(name),
    ...more,
  });
export const fill = (
  seconds: number,
  name: string,
  value: unknown,
  more: More = {}
) =>
  event("fill", seconds, {
    element: { tag: "input", name },
    ref: `field:${name}`,
    field: name.toLowerCase(),
    value,
    locator: role(name, "textbox"),
    ...more,
  });
export const password = (seconds: number) =>
  event("fill", seconds, {
    element: { tag: "input", name: "Password" },
    ref: "field:Password",
    field: "password",
    isPassword: true,
    locator: { by: "label", name: "Password" },
  });
/** A call to the site `seconds` after the start. */
export const call = (
  seconds: number,
  method: string,
  path: string,
  more: Omit<Parameters<typeof harEntry>[0], "method" | "url"> = {}
): Entry => ({
  ...harEntry({ method, url: `${SITE}${path}`, ...more }),
  startedDateTime: at(seconds),
});

export const recordingOf = (
  entries: Entry[],
  events: unknown[],
  more: Partial<Recording> = {}
): Recording => ({
  entries,
  origins: [],
  untickedLinks: [],
  skipFields: [],
  uniqueValues: [],
  cleanUp: [],
  isCleaned: false,
  refusals: { statuses: {}, openCalls: [] },
  actions: addEvents([], events),
  ...more,
});
export const textOf = (
  entries: Entry[],
  events: unknown[],
  options?: { redact?: boolean }
): string => browserTest(recordingOf(entries, events), options).text;
/** The calls each step of a test waits for, as { title of the step: [call] }. */
export const waits = (text: string) =>
  Object.fromEntries(
    text
      .split("test.step(")
      .slice(1)
      .map((part) => [
        String(parse(part.slice(0, part.indexOf(", async")))),
        [...part.matchAll(/`(?<call>[A-Z]+ \$\{BASE_URL[^`]*)`/gu)].map(
          ([, wanted]) =>
            there(wanted, "the call").replace(/\$\{BASE_URL(?:_\d)?\}/u, "")
        ),
      ])
  );
export const refresh = (seconds: number): Entry =>
  call(seconds, "GET", "/api/rooms", {
    response: { data: [{ id: ID, name: "Boardroom" }] },
  });
export const room = { data: { id: ID, name: "Boardroom" } };

export const inRow = (...rows: unknown[]) => ({
  ways: rows.map((path) => ({ rows: [path].flat(), locator: role("Add") })),
});
export const byText = (id: string) => ({ kind: "li", in: "text", id });
export const doneIn = (script: string, title: string) =>
  there(
    script
      .split("test.step(")
      .find((part) => part.startsWith(JSON.stringify(title))),
    `the step ${title}`
  );

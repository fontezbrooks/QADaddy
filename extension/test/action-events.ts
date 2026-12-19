// The events that the tests of the recorded actions give to the code.

import { withVariables } from "../lib/actions.ts";
import { chainOf, toHar } from "../lib/recording.ts";
import type { Entry, RecordedAction, Recording } from "../lib/types.ts";
import { get, parse } from "./helpers.ts";

export const SITE = "http://localhost:3000";
export const API = "https://api.test";
const VERSION = "0.1.0";

/** The time `seconds` after the first one of the hand-built entries. */
export const at = (seconds: number): string =>
  new Date(
    Date.UTC(2026, 11, 14, 18, 0, 0, Math.round(seconds * 1000))
  ).toISOString();
type More = Record<string, unknown>;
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
    ...more,
  });
export const password = (seconds: number, field: unknown = "password") =>
  event("fill", seconds, {
    element: { tag: "input", name: "Password" },
    ref: "field:Password",
    field,
    isPassword: true,
  });
export const kinds = (actions: RecordedAction[]): string[] =>
  actions.map(({ kind }) => kind);

export const recordingOf = (
  entries: Entry[],
  more: Partial<Recording> = {}
): Recording => ({
  entries,
  origins: [],
  untickedLinks: [],
  skipFields: [],
  uniqueValues: [],
  cleanUp: [],
  refusals: { statuses: {}, openCalls: [] },
  actions: [],
  isCleaned: false,
  ...more,
});
export const save = (recording: Recording, options?: { redact?: boolean }) =>
  toHar(recording, { version: VERSION, ...options });
export const savedActions = (
  recording: Recording,
  options?: { redact?: boolean }
): unknown =>
  get(parse(save(recording, options).text), "log", "_QADaddy", "actions");
export const named = (
  actions: RecordedAction[],
  entries: Entry[]
): RecordedAction[] => {
  const { steps, activeLinks } = chainOf(recordingOf(entries));
  return withVariables(actions, steps, activeLinks);
};

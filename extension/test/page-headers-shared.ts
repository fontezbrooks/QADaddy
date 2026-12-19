// What the tests of the request headers share: a recording with the headers of a page, what is made from it, and what must hold for a secret.

import assert from "node:assert/strict";

import { buildPlan } from "../lib/codegen.ts";
import {
  GENERATORS,
  chainOf,
  fromHar,
  refusalTest,
  toHar,
} from "../lib/recording.ts";
import type { NamedValue, Recording } from "../lib/types.ts";
import { harEntry } from "./helpers.ts";
import { API, recordingOf } from "./refusal-recordings.ts";

export const named = (headers: Record<string, string>): NamedValue[] =>
  Object.entries(headers).map(([name, value]) => ({ name, value }));
/** A recording of one call with these headers. */
export const callWith = (headers: Record<string, string>): Recording =>
  recordingOf([
    harEntry({
      url: `${API}/notes`,
      headers: { Authorization: "Bearer recorded-1", ...headers },
      second: 1,
    }),
  ]);

/** Each script of a recording that sends its calls. */
export const scriptsOf = (
  recording: Recording,
  redact = true
): Record<string, string> => {
  const { steps, activeLinks } = chainOf(recording);
  return {
    ...Object.fromEntries(
      Object.entries(GENERATORS).map(([language, generate]) => [
        language,
        generate(steps, activeLinks, { redact }),
      ])
    ),
    refusal: refusalTest(recording, { redact }).text,
  };
};
/** The variables that a script of the recording needs. */
export const variablesOf = (recording: Recording): string[] => {
  const { steps, activeLinks } = chainOf(recording);
  return buildPlan(steps, activeLinks, true).secrets.map(({ name }) => name);
};
export const save = (
  recording: Recording
): { text: string; isSameScript: boolean } =>
  toHar(recording, { version: "0.2.0" });

/** Nothing in the scripts and the saved file says the value, and a variable has its place. */
export const checkSecret = (
  headers: Record<string, string>,
  secret: string,
  variable: string
): void => {
  const recording = callWith(headers);
  const saved = save(recording);

  assert.ok(
    variablesOf(recording).includes(variable),
    String(variablesOf(recording))
  );
  for (const script of Object.values(scriptsOf(recording))) {
    assert.ok(!script.includes(secret), "the value is in a script");
    assert.ok(script.includes(variable));
  }
  assert.ok(saved.isSameScript);
  assert.deepEqual(
    scriptsOf(fromHar(saved.text)),
    scriptsOf(recording),
    "the saved file gives the same scripts"
  );
  if (!secret.includes("redacted")) {
    assert.ok(!saved.text.includes(secret), "the value is in the saved file");
  }
};

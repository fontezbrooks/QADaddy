// What the tests of the removed secrets share: a file is saved, opened again and searched.

import assert from "node:assert/strict";

import { fromHar, toHar } from "../lib/recording.ts";
import type { Entry, Recording } from "../lib/types.ts";
import { harEntry } from "./helpers.ts";

export const API = "https://api.test";
export const FORM = "application/x-www-form-urlencoded";
const BOUNDARY = "----WebKitFormBoundaryNrp7LWDDNDLuz8GN";
export const MULTIPART = `multipart/form-data; boundary=${BOUNDARY}`;

export const recordingOf = (entries: Entry[]): Recording => ({
  entries,
  origins: [],
  untickedLinks: [],
  skipFields: [],
  uniqueValues: [],
  cleanUp: [],
  isCleaned: false,
  refusals: { statuses: {}, openCalls: [] },
  actions: [],
});
export const save = (entries: Entry[]) =>
  toHar(recordingOf(entries), { version: "0.1.0" });
export const opened = (entries: Entry[]): Recording =>
  fromHar(save(entries).text);
export const post = (
  path: string,
  body: unknown,
  more: Omit<Parameters<typeof harEntry>[0], "url"> = {}
): Entry => harEntry({ method: "POST", url: `${API}${path}`, body, ...more });
export const multipart = (
  fields: [disposition: string, value: string][]
): string =>
  `${fields.map(([disposition, value]) => `--${BOUNDARY}\r\nContent-Disposition: form-data; ${disposition}\r\n\r\n${value}\r\n`).join("")}--${BOUNDARY}--\r\n`;

// Every form a value can have in the file: plain, in a JSON text inside the JSON file, and percent-encoded.
const formsOf = (value: string): string[] => {
  const quoted = JSON.stringify(value).slice(1, -1);
  return [
    value,
    quoted,
    JSON.stringify(quoted).slice(1, -1),
    encodeURIComponent(value),
    new URLSearchParams([["", value]]).toString().slice(1),
  ];
};

/** Fails when a secret is anywhere in the saved file, and returns what saving said. */
export const checkGone = (entries: Entry[], secrets: string[]) => {
  const saved = save(entries);
  for (const secret of secrets) {
    for (const form of formsOf(secret)) {
      assert.ok(!saved.text.includes(form), `${form} is still in the file`);
    }
  }
  return saved;
};

/** The same, and the file still gives the script the recording gives. */
export const checkClean = (entries: Entry[], secrets: string[]): void => {
  assert.equal(
    checkGone(entries, secrets).isSameScript,
    true,
    "the file gives the same script"
  );
};

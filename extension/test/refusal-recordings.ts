// The recordings from which the refusal tests are made, for refusals.test.ts and refusals-steps.test.ts.

import { readFileSync } from "node:fs";

import { fromHar, refusalTest } from "../lib/recording.ts";
import { NO_CHOICES } from "../lib/refusals.ts";
import type { Choices, Entry, Recording } from "../lib/types.ts";
import { get, harEntry } from "./helpers.ts";
import { FIRST, SECOND, runRefusals } from "./mini-site.ts";
import type { SiteAnswer, SiteCall } from "./mini-site.ts";

export const ENV = { QADADDY_PASSWORD: FIRST.password };
export const BOTH = {
  ...ENV,
  QADADDY_EMAIL_2: SECOND.email,
  QADADDY_PASSWORD_2: SECOND.password,
};
export const API = "https://api.example.com";
export const UUID = "11111111-1111-4111-8111-111111111111";
export const OTHER_UUID = "22222222-2222-4222-8222-222222222222";

export const fixture = (name: string): Recording =>
  fromHar(
    readFileSync(
      new URL(`fixtures/demo-${name}-chain.har.json`, import.meta.url),
      "utf-8"
    )
  );
export const recordingOf = (
  entries: Entry[],
  refusals: Choices = NO_CHOICES
): Recording => ({
  entries,
  origins: [],
  untickedLinks: [],
  skipFields: [],
  uniqueValues: [],
  cleanUp: [],
  actions: [],
  isCleaned: false,
  refusals,
});
const pathOf = ({ url }: { url: string }): string => new URL(url).pathname;
export const callOf = (call: { method: string; url: string }): string =>
  `${call.method} ${pathOf(call)}`;

// A chain of its own: sign in with a bearer token, make a record, use it.
export const SIGN_IN = harEntry({
  method: "POST",
  url: `${API}/login`,
  body: { email: "sam@example.com", password: "secret-1" },
  response: { accessToken: "token-abc123def456" },
  second: 1,
});
export const BEARER = { Authorization: "Bearer token-abc123def456" };
export const MAKE = harEntry({
  method: "POST",
  url: `${API}/notes`,
  headers: BEARER,
  body: { text: "hi" },
  status: 201,
  response: { id: UUID },
  second: 2,
});
export const READ = harEntry({
  url: `${API}/notes/${UUID}`,
  headers: BEARER,
  response: { id: UUID, text: "hi" },
  second: 3,
});

export const made = (entries: Entry[], refusals?: Choices) =>
  refusalTest(recordingOf(entries, refusals));
/** The calls the test of `entries` sends that must be refused, as "kind: call". */
export const callsOf = (entries: Entry[], refusals?: Choices): string[] =>
  made(entries, refusals).calls.map(({ kind, call }) => `${kind}: ${call}`);
export const notesOf = (entries: Entry[], refusals?: Choices): string =>
  made(entries, refusals).notes.join("\n");

export interface NotesOptions {
  env?: Record<string, string>;
  refusals?: Choices;
  real?: (call: SiteCall, who: string) => SiteAnswer | undefined;
}

const ok = (body: unknown, status = 200): SiteAnswer => ({
  status,
  body: JSON.stringify(body),
});

/** Runs the notes chain against answers of its own: `refused(call, kind)` gives the answer to the calls that should be refused. */
export const runNotes = (
  entries: Entry[],
  refused: (call: SiteCall, kind: string) => SiteAnswer,
  {
    env = {
      QADADDY_PASSWORD: "a",
      QADADDY_EMAIL_2: "b@example.com",
      QADADDY_PASSWORD_2: "b",
    },
    refusals,
    real,
  }: NotesOptions = {}
) => {
  let count = 0;
  const owners = new Map<string, string>();
  const answerTo = (call: SiteCall): SiteAnswer => {
    const who = /token-for-(?<user>\w)/u.exec(
      call.headers.Authorization ?? ""
    )?.[1];
    if (pathOf(call) === "/login") {
      return get(call.data, "password") === "wrong"
        ? { status: 401 }
        : ok({
            accessToken: `token-for-${get(call.data, "password")}-0000000001`,
          });
    }
    const id = Object.keys(Object.fromEntries(owners)).find((known) =>
      `${call.url}${JSON.stringify(call.data ?? "")}`.includes(known)
    );
    if (who === undefined) {
      return refused(call, "no sign-in");
    }
    if (id !== undefined && owners.get(id) !== who) {
      return refused(call, "other user");
    }
    const own = real?.(call, who);
    if (own) {
      return own;
    }
    if (call.method === "POST" && id === undefined) {
      const fresh = `33333333-3333-4333-8333-${String((count += 1)).padStart(12, "0")}`;
      owners.set(fresh, who);
      return ok({ id: fresh }, 201);
    }
    return ok({ id, text: "hi" });
  };
  return runRefusals(made(entries, refusals).text, { answerTo }, { env });
};
export const REFUSE = (_call: SiteCall, kind: string): SiteAnswer => ({
  status: kind === "no sign-in" ? 401 : 404,
});

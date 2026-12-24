// Recordings whose session cookie no recorded call of the API set: the browser had it from a page that QADaddy does not replay. Each export
// must send that session, with no cookie copied by hand. A form that sends a password is replayed with its page load (form-sign-in.test.ts);
// a form with a one-time code is not. All values here are made up.

import type { Entry, Recording } from "../lib/types.ts";
import { harEntry } from "./helpers.ts";
import { FROM_NETWORK } from "./openapi-shared.ts";
import { recordingOf } from "./redact-shared.ts";

export const SITE = "https://app.test";

const page = (
  second: number,
  method: string,
  path: string,
  {
    sent = {},
    sets,
    body = "user=sam&password=fake-password",
  }: { sent?: Record<string, string>; sets?: string; body?: string } = {}
): Entry =>
  harEntry({
    method,
    url: `${SITE}${path}`,
    second,
    resourceType: "document",
    headers: { ...FROM_NETWORK, ...sent },
    ...(method === "GET"
      ? {}
      : {
          body,
          type: "application/x-www-form-urlencoded",
        }),
    responseHeaders: sets === undefined ? {} : { "Set-Cookie": sets },
    mimeType: "text/html",
    text: "<html></html>",
  });

const call = (second: number, path: string, cookie: string): Entry =>
  harEntry({
    url: `${SITE}${path}`,
    second,
    resourceType: "xhr",
    headers: { ...FROM_NETWORK, Cookie: cookie },
    response: { ok: true },
  });

export interface SessionCase {
  what: string;
  /** The name and value of the session cookie the calls sent. */
  name: string;
  value: string;
  recording: Recording;
}

const sessionCase = (
  what: string,
  name: string,
  value: string,
  before: Entry[]
): SessionCase => ({
  what,
  name,
  value,
  recording: {
    ...recordingOf([
      ...before,
      call(10, "/api/me", `${name}=${value}`),
      call(11, "/api/notes", `${name}=${value}`),
    ]),
    origins: [SITE],
  },
});

export const CASES: SessionCase[] = [
  sessionCase(
    "a GET of an auth callback set the session cookie",
    "sid",
    "fake-signed-in-a",
    [
      page(1, "GET", "/auth/callback?code=fake-code", {
        sets: "sid=fake-signed-in-a; Path=/; HttpOnly",
      }),
    ]
  ),
  sessionCase(
    "a page load handed out PHPSESSID and a form with a one-time code signed in that session without a new cookie",
    "PHPSESSID",
    "fake-session-b",
    [
      page(1, "GET", "/", { sets: "PHPSESSID=fake-session-b; path=/" }),
      page(5, "POST", "/login", {
        sent: { Cookie: "PHPSESSID=fake-session-b" },
        body: "user=sam&code=fake-code-b",
      }),
    ]
  ),
  sessionCase(
    "the browser held PHPSESSID before the recording",
    "PHPSESSID",
    "fake-session-c",
    []
  ),
];

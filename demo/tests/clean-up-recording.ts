// Records a session on the demo site as a person makes it: sign in, make a room and an asset, look at the rooms, and delete both. The
// calls are really sent, so the recording holds what the site answers.

import assert from "node:assert/strict";

import { fromHar, toHar } from "../../extension/lib/recording.ts";
import type { Entry } from "../../extension/lib/types.ts";
import { get, harEntry, stringOf } from "../../extension/test/helpers.ts";
import { CLOCK, request } from "./api-client.ts";

/** The name of the room. The seeded user can have an older room with it. */
export const ROOM_NAME = "Boardroom";
/** The marks for the two last calls, as a saved file holds them. */
export const MARKS = ["8:DELETE", "9:DELETE"];

interface User {
  email: string;
  password: string;
}

/**
 * The saved file of a session. Its step 8 reads a room that is gone when the recording is replayed if `isBroken`, so that step then fails.
 * With `isKept` it holds the password, as the panel saves it now; without, its secrets are taken out, as an older version saved it.
 */
export const recordSession = async (
  base: string,
  user: User,
  { isBroken = false, cleanUp = MARKS, isKept = false } = {}
): Promise<string> => {
  const entries: Entry[] = [];
  let cookie = "";
  let token = "";
  const send = async (
    method: string,
    path: string,
    body?: unknown
  ): Promise<unknown> => {
    const headers: Record<string, string> = {
      // A browser sends Origin with every write.
      ...(method === "GET" ? {} : { Origin: base }),
      ...(cookie === "" ? {} : { Cookie: cookie }),
      ...(method === "GET" || token === "" ? {} : { "X-CSRF-Token": token }),
    };
    const { status, json, setCookie } = await request(
      base,
      method,
      path,
      body,
      headers
    );
    assert.ok(status < 300, `${method} ${path} got ${status}`);
    entries.push(
      harEntry({
        method,
        url: base + path,
        headers,
        ...(body === undefined ? {} : { body }),
        status,
        response: json,
        responseHeaders:
          setCookie.length === 0 ? {} : { "Set-Cookie": setCookie.join("\n") },
        second: entries.length,
      })
    );
    if (setCookie.length > 0) {
      cookie = setCookie.map((line) => line.split(";")[0]).join("; ");
    }
    return json;
  };
  const takeToken = async (): Promise<void> => {
    const answer = await send("GET", "/api/csrf");
    token = stringOf(get(answer, "data", "csrfToken"), "the CSRF token");
  };
  const make = async (path: string, body: unknown): Promise<string> => {
    const answer = await send("POST", path, body);
    return stringOf(get(answer, "data", "id"), "the id of the new record");
  };

  await send("POST", "/api/auth/sign-in/email", user);
  await takeToken();
  // A room that only the recording knows: it is made and deleted behind its back.
  const gone = await make("/api/rooms", { name: "Gone before the replay" });
  entries.pop();
  const room = await make("/api/rooms", { name: ROOM_NAME });
  const asset = await make("/api/assets", CLOCK);
  await send("POST", `/api/rooms/${room}/assets`, { assetId: asset });
  await takeToken();
  await send("GET", `/api/rooms/${room}`);
  await send("GET", `/api/rooms/${isBroken ? gone : room}`);
  await send("DELETE", `/api/assets/${asset}`);
  await send("DELETE", `/api/rooms/${room}`);
  await send("GET", "/api/rooms");
  await send("DELETE", `/api/rooms/${gone}`);
  entries.pop();
  const recording = { ...fromHar('{"log":{"entries":[]}}'), entries, cleanUp };
  return toHar(recording, { version: "0.2.0", redact: !isKept }).text;
};

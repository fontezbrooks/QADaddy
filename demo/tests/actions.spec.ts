// Tests for the one Server Action of the demo site (rename a room), run over real HTTP against `next start`.
// A browser calls an action with a POST to the page's own URL: the action's id in the Next-Action
// header and the arguments in React's own encoding. The id is made by the build, so the test reads it
// from the build's manifest; a recorded id would be wrong after the next build.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { test, before, after } from "node:test";
import { fileURLToPath } from "node:url";

import {
  get,
  itemAt,
  parse,
  recordOf,
  stringOf as textOf,
  fieldOf,
} from "../../extension/test/helpers.ts";
import { itemOf } from "./reading.ts";
import type { Item } from "./reading.ts";
import { build, start } from "./site.ts";
import type { Site } from "./site.ts";

const MANIFEST = fileURLToPath(
  new URL("../.next/server/server-reference-manifest.json", import.meta.url)
);
const PASSWORD = "correct-horse-battery";
const MAX_NAME_LENGTH = 100;

let dir: string;
let app: Site;
let actionId: string;
let owner: string;

/** Sends JSON as the page does: the session cookie, and the CSRF token on a write. */
const api = async (
  cookie: string,
  method: string,
  path: string,
  body?: unknown
): Promise<{ status: number; json: unknown }> => {
  const headers: Record<string, string> = {
    Origin: app.base,
    Cookie: cookie,
    "Content-Type": "application/json",
  };
  if (method !== "GET" && !path.startsWith("/api/auth/")) {
    const csrfResponse = await fetch(`${app.base}/api/csrf`, {
      headers: { Cookie: cookie },
    });
    headers["X-CSRF-Token"] = textOf(
      get(await csrfResponse.json(), "data", "csrfToken"),
      "the CSRF token"
    );
  }
  const response = await fetch(app.base + path, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return {
    status: response.status,
    json: await response.json().catch(() => null),
  };
};

const signUp = async (email: string): Promise<string> => {
  const response = await fetch(`${app.base}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { Origin: app.base, "Content-Type": "application/json" },
    body: JSON.stringify({
      name: email.split("@")[0],
      email,
      password: PASSWORD,
    }),
  });
  assert.equal(
    response.status,
    200,
    `sign-up failed: ${await response.text()}`
  );
  return response.headers
    .getSetCookie()
    .map((line) => line.split(";")[0])
    .join("; ");
};

/**
 * Calls renameRoom(roomId, formData) as React does: argument 0 is the list of arguments, and the
 * form that is argument 1 has its fields under "_1_". Returns the status and what the action returned.
 */
const renameRoom = async (
  roomId: unknown,
  name: string | undefined,
  {
    cookie,
    origin = app.base,
    id = actionId,
  }: { cookie?: string | undefined; origin?: string; id?: string | null }
): Promise<{ status: number; type: string; result: unknown; text: string }> => {
  const action: Record<string, string> =
    id === null ? {} : { "Next-Action": id };
  const body = new FormData();
  if (name !== undefined) {
    body.set("_1_name", name);
  }
  body.set("0", JSON.stringify([roomId, "$K1"]));
  const response = await fetch(`${app.base}/`, {
    method: "POST",
    headers: {
      ...action,
      Accept: "text/x-component",
      Origin: origin,
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body,
    redirect: "manual",
  });
  const text = await response.text();
  // The answer is React's stream of rows, "1:{...}". The action's own result is the row with `name` or `error`.
  const rows = text.split("\n").flatMap((line): unknown[] => {
    try {
      return [parse(line.slice(line.indexOf(":") + 1))];
    } catch {
      return [];
    }
  });
  const result = rows.find(
    (row) =>
      row !== null &&
      typeof row === "object" &&
      ("error" in row || "name" in row)
  );
  return {
    status: response.status,
    type: response.headers.get("content-type") ?? "",
    result,
    text,
  };
};

const createRoom = async (
  cookie: string,
  name = "Boardroom"
): Promise<Item> => {
  const { status, json } = await api(cookie, "POST", "/api/rooms", { name });
  assert.equal(status, 201);
  return itemOf(get(json, "data"));
};

const nameOf = async (cookie: string, roomId: string): Promise<unknown> =>
  get(
    await fieldOf(api(cookie, "GET", `/api/rooms/${roomId}`), "json"),
    "data",
    "name"
  );
/** What the action says went wrong. '' when it says nothing. */
const errorIn = (result: unknown): string =>
  textOf(get(result ?? {}, "error") ?? "", "the error");

before(async () => {
  dir = mkdtempSync(nodePath.join(tmpdir(), "qadaddy-actions-"));
  if (!process.env.SKIP_BUILD) {
    build(nodePath.join(dir, "build.db"));
  }
  const ids = Object.entries(
    recordOf(
      get(parse(readFileSync(MANIFEST, "utf-8")), "node") ?? {},
      "the actions"
    )
  )
    .filter(([, action]) => get(action, "exportedName") === "renameRoom")
    .map(([id]) => id);
  assert.equal(ids.length, 1, "the build has one renameRoom Server Action");
  actionId = itemAt(ids, 0);
  app = await start(nodePath.join(dir, "test.db"), { AUTH_RATE_LIMIT: "off" });
  owner = await signUp("olivia@example.com");
});

after(async () => {
  await app?.stop();
  rmSync(dir, { recursive: true, force: true });
});

test("the owner renames a room with the Server Action, and the JSON API then returns the new name", async () => {
  const room = await createRoom(owner);

  const answer = await renameRoom(room.id, "  Main boardroom  ", {
    cookie: owner,
  });

  assert.equal(answer.status, 200);
  assert.match(answer.type, /^text\/x-component/u);
  assert.deepEqual(answer.result, { name: "Main boardroom" });
  assert.deepEqual(
    get(
      await fieldOf(api(owner, "GET", `/api/rooms/${room.id}`), "json"),
      "data"
    ),
    { ...room, name: "Main boardroom" }
  );
});

test("without a session the action renames nothing and says to sign in", async () => {
  const room = await createRoom(owner);

  for (const cookie of [undefined, "better-auth.session_token=not-a-session"]) {
    const answer = await renameRoom(room.id, "Taken over", { cookie });

    assert.match(errorIn(answer.result), /Not signed in/u, answer.text);
  }
  assert.equal(await nameOf(owner, room.id), "Boardroom");
});

test("another user cannot rename the room, and neither can a guest who accepted an invite to it", async () => {
  const room = await createRoom(owner);
  const stranger = await signUp("sam@example.com");
  const guest = await signUp("gina@example.com");
  const invite = itemOf(
    get(
      await fieldOf(
        api(owner, "POST", `/api/rooms/${room.id}/invites`),
        "json"
      ),
      "data"
    )
  );
  assert.equal(
    await fieldOf(
      api(guest, "POST", `/api/rooms/${room.id}/invites/${invite.id}/accept`),
      "status"
    ),
    200
  );
  assert.equal(
    await nameOf(guest, room.id),
    "Boardroom",
    "the guest can read the room"
  );

  for (const cookie of [stranger, guest]) {
    const answer = await renameRoom(room.id, "Taken over", { cookie });

    assert.deepEqual(answer.result, { error: `Room not found: ${room.id}` });
  }
  assert.equal(await nameOf(owner, room.id), "Boardroom");
});

test("the action validates the name as the JSON API does, and the room id", async () => {
  const room = await createRoom(owner);

  for (const name of [undefined, "", "   ", "x".repeat(MAX_NAME_LENGTH + 1)]) {
    const answer = await renameRoom(room.id, name, { cookie: owner });

    assert.match(errorIn(answer.result), /"name"/u, answer.text);
  }
  assert.deepEqual(
    await fieldOf(
      renameRoom("00000000-0000-4000-8000-000000000000", "Nowhere", {
        cookie: owner,
      }),
      "result"
    ),
    { error: "Room not found: 00000000-0000-4000-8000-000000000000" }
  );
  assert.match(
    errorIn(
      await fieldOf(
        renameRoom(["not", "a", "string"], "Nowhere", { cookie: owner }),
        "result"
      )
    ),
    /Room not found/u
  );
  assert.equal(await nameOf(owner, room.id), "Boardroom");
});

test("a POST from another origin, with an action id of another build, or without the id, renames nothing", async () => {
  const room = await createRoom(owner);

  const crossSite = await renameRoom(room.id, "Taken over", {
    cookie: owner,
    origin: "https://evil.example",
  });
  const staleId = await renameRoom(room.id, "Taken over", {
    cookie: owner,
    id: actionId.replace(/.$/u, (last) => (last === "0" ? "1" : "0")),
  });
  const noId = await renameRoom(room.id, "Taken over", {
    cookie: owner,
    id: null,
  });

  assert.equal(crossSite.status, 500, "Next.js compares Origin with Host");
  assert.equal(crossSite.result, undefined);
  // What a replay of the recorded request gets: after the next build its id names nothing.
  assert.deepEqual(
    [staleId.status, staleId.text],
    [409, "Server Action unavailable."]
  );
  assert.deepEqual(
    [noId.status, noId.text],
    [400, "Invalid Server Action request."]
  );
  assert.equal(await nameOf(owner, room.id), "Boardroom");
});

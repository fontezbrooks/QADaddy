// What the tests of the file for an AI tool share: a small API that answers as a test says, a recording of it, and a run of the tool with the
// Playwright of player/, which really sends the calls.

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingHttpHeaders, Server } from "node:http";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { after, before } from "node:test";
import { fileURLToPath } from "node:url";

import { expected } from "../../extension/lib/correlate.ts";
import { fromHar, toHar } from "../../extension/lib/recording.ts";
import type { Entry, Recording } from "../../extension/lib/types.ts";
import {
  closeServer,
  harEntry,
  listening,
  portOf,
} from "../../extension/test/helpers.ts";
import type { EntryMore } from "../../extension/test/helpers.ts";
import { describeFailure } from "../failure.ts";
import { cli, makeProject, signsIn, write } from "./tool.ts";

const PLAYER = fileURLToPath(new URL("player", import.meta.url));
export const API = "http://localhost:3000";
export const PASSWORD = "marker-Secret/7Qx2";

/** What the API of a test gets, and what it answers. "cut" ends the connection in the middle of the answer, "none" before it. */
export interface Asked {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: string;
}
export interface Answered {
  status?: number;
  headers?: Record<string, string | string[]>;
  /** A JSON value, or text or bytes that are sent as they are. */
  body?: unknown;
  end?: "cut" | "none" | "never";
}
type Api = (asked: Asked) => Answered;

let api: Api = () => ({});
const server: Server = createServer((request, response) => {
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => chunks.push(chunk));
  request.on("end", () => {
    const { status, headers, body, end } = api({
      method: request.method ?? "",
      path: request.url ?? "",
      headers: request.headers,
      body: Buffer.concat(chunks).toString(),
    });
    if (end === "none") {
      request.socket.destroy();
      return;
    }
    const isRaw = typeof body === "string" || Buffer.isBuffer(body);
    const bytes = Buffer.from(isRaw ? body : JSON.stringify(body ?? {}));
    if (end === "never") {
      return;
    }
    response.writeHead(status ?? 200, {
      "Content-Type": "application/json",
      ...(end === "cut" ? { "Content-Length": bytes.length + 10 } : {}),
      ...headers,
    });
    response.write(bytes);
    if (end === "cut") {
      setTimeout(() => request.socket.destroy(), 20);
    } else {
      response.end();
    }
  });
});
before(() => listening(server));
after(() => closeServer(server));
export const address = (): string => `http://127.0.0.1:${portOf(server)}`;
/** What the API answers from now on, for a test that starts the tool itself. */
export const answerWith = (answer: Api): void => {
  api = answer;
};

/** A call to the API, recorded. */
export const call = (
  second: number,
  method: string,
  url: string,
  more: EntryMore = {}
): Entry => harEntry({ method, url: `${API}${url}`, second, ...more });

export const ROOM = "11111111-1111-4111-8111-111111111111";
export const NEW_ROOM = "22222222-2222-4222-8222-222222222222";
export const TOKEN = "rec0rded-T0ken-abcdef123456";
/** A sign-in, a room that is made, and the room as it is read again. */
export const CHAIN: Entry[] = [
  call(1, "POST", "/api/sign-in", {
    body: { email: "demo@example.com", password: "recorded-pass-1" },
    response: { token: TOKEN, user: { id: 7, name: "Demo" } },
  }),
  call(2, "POST", "/api/rooms", {
    headers: { Authorization: `Bearer ${TOKEN}` },
    body: { name: "Lobby" },
    status: 201,
    response: { data: { id: ROOM, name: "Lobby", seats: 4 } },
  }),
  call(3, "GET", `/api/rooms/${ROOM}`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
    response: { data: { id: ROOM, name: "Lobby", seats: 4 } },
  }),
];
export const LIVE_TOKEN = "l1ve-T0ken-zyx987wvu654";
/** The line that `run` says on stderr for a recording of CHAIN whose secrets were taken out, as `runAgainst` saves it by default. */
export const SIGNS_IN = signsIn("rooms.har.json", true, "POST /api/sign-in");
/** The API as it was recorded, with new values. `change` gives another answer to some calls. */
export const asRecorded =
  (change?: (asked: Asked) => Answered | undefined): Api =>
  (asked) => {
    const changed = change?.(asked);
    if (changed !== undefined) {
      return changed;
    }
    if (asked.path === "/api/sign-in") {
      return { body: { token: LIVE_TOKEN, user: { id: 7, name: "Demo" } } };
    }
    const body = { data: { id: NEW_ROOM, name: "Lobby", seats: 4 } };
    return { status: asked.method === "POST" ? 201 : 200, body };
  };
/** `asRecorded()` with another answer to the third call. */
export const thirdIs = (answered: Answered): Api =>
  asRecorded(({ method, path: url }) =>
    method === "GET" && url.startsWith("/api/rooms/") ? answered : undefined
  );

/** A saved recording. With `redact: false` its secrets are still in it, as in a file that Chrome exports. */
export const harOf = (
  entries: Entry[],
  more: Partial<Recording> = {},
  { redact = true } = {}
): string =>
  toHar(
    {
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
    },
    { version: "0.1.0", redact }
  ).text;

export interface Ran {
  code: unknown;
  stdout: string;
  stderr: string;
  folder: string;
  /** The files for an AI tool, by their names. */
  files: Record<string, string>;
  /** What is left in the temporary folder. */
  left: string[];
}
interface RunOptions {
  recordings?: Record<string, string>;
  args?: string[];
  env?: Record<string, string | undefined>;
  folder?: string;
}

/** A project with the Playwright of player/ in it. */
export const playerProject = (): string => {
  const folder = makeProject({ hasPlaywright: false });
  const own = path.join(folder, "node_modules/@playwright/test");
  mkdirSync(path.join(folder, "tmp"));
  for (const name of ["index", "cli"]) {
    const text = readFileSync(path.join(PLAYER, `${name}.ts`), "utf-8");
    write(
      own,
      `${name}.js`,
      stripTypeScriptTypes(text).replace("./index.ts", "./index.js")
    );
  }
  write(
    own,
    "package.json",
    '{"name":"@playwright/test","type":"module","exports":{".":"./index.js","./cli":"./cli.js"}}'
  );
  return folder;
};

export const filesIn = (folder: string): Record<string, string> =>
  Object.fromEntries(
    readdirSync(path.join(folder, ".qadaddy"))
      .filter((name) => name.endsWith(".md"))
      .map((name) => [
        name,
        readFileSync(path.join(folder, ".qadaddy", name), "utf-8"),
      ])
  );

/** Runs the recordings against `answer`, in a new project unless `folder` is given. */
export const runAgainst = async (
  answer: Api,
  {
    recordings = { "rooms.har.json": harOf(CHAIN) },
    args = [],
    env = {},
    folder = playerProject(),
  }: RunOptions = {}
): Promise<Ran> => {
  answerWith(answer);
  const names = Object.entries(recordings).map(([name, text]) =>
    write(folder, name, text)
  );
  const ended = await cli(["run", ...names, ...args], {
    cwd: folder,
    env: {
      BASE_URL: address(),
      QADADDY_PASSWORD: PASSWORD,
      TMPDIR: path.join(folder, "tmp"),
      ...env,
    },
  });
  return {
    ...ended,
    folder,
    files: filesIn(folder),
    left: readdirSync(path.join(folder, "tmp")),
  };
};

interface Known {
  /** The file of the recording. */
  file?: string;
  /** What Playwright says of the test. */
  error?: string;
  hasOptions?: boolean;
  more?: Partial<Recording>;
}
/**
 * The file for a test that failed so, made without a run: for the tests that need hundreds of them. `answers` are those to the first calls, and
 * the last one is of the step that failed. One more than there are calls comes after a redirect.
 */
export const textOfFailure = (
  entries: Entry[],
  answers: Answered[],
  { file = "a.har.json", error = "", hasOptions = false, more = {} }: Known = {}
): string => {
  const calls = answers.map(({ status = 200, headers = {}, body, end }, at) => {
    const isRaw = typeof body === "string" || Buffer.isBuffer(body);
    const bytes = Buffer.from(isRaw ? body : JSON.stringify(body ?? {}));
    const { method, url } = expected(
      entries[at] ?? entries.at(-1),
      "a call"
    ).request;
    return {
      method,
      url,
      status,
      headers: Object.entries({
        "Content-Type": "application/json",
        ...headers,
      }).map(([name, value]) => ({ name, value: String(value) })),
      body: bytes.toString("base64"),
      size: bytes.length,
      isWhole: end !== "cut",
    };
  });
  return describeFailure(
    {
      file,
      name: `${path.basename(file, ".har.json")}.spec.ts`,
      text: "",
      recording: fromHar(harOf(entries, more, { redact: false })),
      hasOptions,
    },
    {
      file: "/a/x.spec.ts",
      retry: 0,
      repeat: 0,
      status: "failed",
      errors: [{ message: error, stack: error }],
      calls,
    }
  );
};

/** The one file of a run that failed. */
export const fileOf = ({ code, stderr, stdout, files }: Ran): string => {
  assert.equal(code, 1, `${stdout}${stderr}`);
  const [text, ...others] = Object.values(files);
  assert.equal(others.length, 0);
  assert.ok(text !== undefined, `${stdout}${stderr}`);
  return text;
};
/** The part of a file under the heading with this number. */
export const section = (text: string, number: number): string => {
  const [, part = ""] = text.split(new RegExp(`^## ${number}\\. `, "mu"));
  return part.split(/^## \d\. /mu)[0] ?? "";
};

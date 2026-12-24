// A plain `qadaddy run` of a file that an older version saved with its secrets taken out checks, before it writes or starts anything, that
// each secret the test cannot do without is set, as `--refusals` and `--browser` do. A file that holds its secrets needs none of them. The
// local API counts the calls that reach it. All values are made up.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import type { Answered, Asked } from "./failing.ts";
import {
  CHAIN,
  address,
  answerWith,
  asRecorded,
  call,
  harOf,
  playerProject,
  runAgainst,
} from "./failing.ts";
import { cli, write } from "./tool.ts";

type Api = (asked: Asked) => Answered;

const OLD_COOKIE = "sid=made-up-old-session-4421";
const API_KEY = "made-up-key-998877665544";
/** A call with a session older than the recording and a key, then the sign-in chain: three secrets that a cleaned file cannot give. */
const KEYED = [
  call(0, "GET", "/api/me", {
    headers: { Cookie: OLD_COOKIE, "X-Api-Key": API_KEY },
    response: { ok: true },
  }),
  ...CHAIN,
];
const ALL_SET = {
  QADADDY_COOKIE: "sid=made-up-set-session-7781",
  QADADDY_X_API_KEY: "made-up-set-key-112233445566",
  QADADDY_PASSWORD: "made-up-set-pass-9",
};
const NONE_SET = {
  QADADDY_COOKIE: undefined,
  QADADDY_X_API_KEY: undefined,
  QADADDY_PASSWORD: undefined,
};

/** The recorded API, and the calls that reached it. */
const counted = (): { api: Api; asked: Asked[] } => {
  const asked: Asked[] = [];
  const recorded = asRecorded(({ path: url }) =>
    url === "/api/me" ? { body: { ok: true } } : undefined
  );
  return {
    api: (one) => {
      asked.push(one);
      return recorded(one);
    },
    asked,
  };
};

const NOT_SET =
  /^qadaddy: Not set in the environment: (?<names>[A-Z0-9_, ]+)\. The test needs a value for each\.\n$/u;

/** The names that the one line on stderr gives, sorted. */
const namesIn = (stderr: string): string[] => {
  const names = NOT_SET.exec(stderr)?.groups?.names;
  assert.ok(names !== undefined, stderr);
  return names.split(", ").toSorted();
};

const stopped = async (
  env: Record<string, string | undefined>,
  args: string[] = []
): Promise<{ names: string[]; asked: Asked[] }> => {
  const { api, asked } = counted();
  answerWith(api);
  const folder = playerProject();
  const ran = await cli(
    ["run", write(folder, "rooms.har.json", harOf(KEYED)), ...args],
    { cwd: folder, env: { BASE_URL: address(), ...env } }
  );

  assert.deepEqual([ran.code, ran.stdout], [2, ""], ran.stderr);
  assert.equal(existsSync(path.join(folder, ".qadaddy")), false);
  for (const value of [OLD_COOKIE, API_KEY, ...Object.values(ALL_SET)]) {
    assert.ok(!ran.stderr.includes(value), ran.stderr);
  }
  return { names: namesIn(ran.stderr), asked };
};

test("run of a cleaned file with nothing set ends with 2 before any call, and names each missing variable", async () => {
  const { names, asked } = await stopped(NONE_SET);

  assert.deepEqual(names, [
    "QADADDY_COOKIE",
    "QADADDY_PASSWORD",
    "QADADDY_X_API_KEY",
  ]);
  assert.deepEqual(asked, []);
});

test("run of a cleaned file names only the variables that are not set, also an empty one", async () => {
  const { names, asked } = await stopped({
    ...ALL_SET,
    QADADDY_X_API_KEY: "",
    QADADDY_COOKIE: undefined,
  });

  assert.deepEqual(names, ["QADADDY_COOKIE", "QADADDY_X_API_KEY"]);
  assert.deepEqual(asked, []);
});

test("run --twice of a cleaned file with nothing set also ends with 2 before any call", async () => {
  const { names, asked } = await stopped(NONE_SET, ["--twice"]);

  assert.deepEqual(names, [
    "QADADDY_COOKIE",
    "QADADDY_PASSWORD",
    "QADADDY_X_API_KEY",
  ]);
  assert.deepEqual(asked, []);
});

test("run of a cleaned file with each variable set runs, and sends the values that are set", async () => {
  const { api, asked } = counted();
  const ran = await runAgainst(api, {
    recordings: { "rooms.har.json": harOf(KEYED) },
    env: ALL_SET,
  });

  assert.equal(ran.code, 0, `${ran.stdout}${ran.stderr}`);
  assert.deepEqual(
    asked.map(({ method, path: url }) => `${method} ${url}`),
    [
      "GET /api/me",
      "POST /api/sign-in",
      "POST /api/rooms",
      "GET /api/rooms/22222222-2222-4222-8222-222222222222",
    ]
  );
  assert.ok(asked[1]?.body.includes(ALL_SET.QADADDY_PASSWORD));
});

test("run of a file that holds its secrets needs no variable, as before", async () => {
  const { api, asked } = counted();
  const ran = await runAgainst(api, {
    recordings: { "rooms.har.json": harOf(KEYED, {}, { redact: false }) },
    env: NONE_SET,
  });

  assert.equal(ran.code, 0, `${ran.stdout}${ran.stderr}`);
  assert.equal(asked.length, 4);
  assert.ok(asked[1]?.body.includes("recorded-pass-1"));
});

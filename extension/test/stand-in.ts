// A stand-in for @playwright/test and its request context, so that a generated test can run with nothing installed.
// demo/tests/playwright.spec.mjs runs the tests with the real one.

import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { before, after } from "node:test";
import { pathToFileURL } from "node:url";

import type { Step } from "../lib/types.ts";
import { itemAt, failureOf, parse } from "./helpers.ts";

const STAND_IN = `
export const test = (title, body) => { globalThis.recorded.tests.push({ title, body }); };
test.step = (title, body) => { globalThis.recorded.titles.push(title); return body(); };
test.step.skip = (title) => { globalThis.recorded.skipped.push(title); };
test.skip = (title) => { globalThis.recorded.skippedTests.push(title); };
test.info = () => ({ timeout: globalThis.recorded.timeout, file: globalThis.recorded.file });
test.use = () => {};
test.afterEach = (title, hook) => { if (hook) globalThis.recorded.hooks.push(hook); };
test.setTimeout = (limit) => { globalThis.recorded.limits.push(limit); };
export const expect = (received, message) => {
  const check = (passed, wanted) => { if (!passed) throw new Error((message || '') + '\\nExpected: ' + wanted + '\\nReceived: ' + received); };
  const text = JSON.stringify;
  const toEqual = (expected) => { if (text(received) !== text(expected)) throw new Error((message || '') + '\\n' + [].concat(received).join('\\n')); };
  return { toEqual, toBe: (expected) => check(Object.is(received, expected), expected), not: { toBe: (other) => check(!Object.is(received, other), 'not ' + other) } };
};
// A soft check that fails is noted, and the test goes on.
expect.soft = (received, message) => ({ toBe: (expected) => {
  try { expect(received, message).toBe(expected); } catch (error) { globalThis.recorded.soft.push(error.message); }
} });
`;
const VARIABLES = [
  "BASE_URL",
  "BASE_URL_2",
  "BASE_URL_3",
  "QADADDY_COOKIE",
  "QADADDY_EMAIL",
  "QADADDY_PASSWORD",
  "QADADDY_AUTHORIZATION",
  "QADADDY_API_KEY",
  "QADADDY_X_API_KEY",
  "QADADDY_X_CSRF_TOKEN",
  "QADADDY_EMAIL_2",
  "QADADDY_PASSWORD_2",
];

/** A test that the loaded file declared, and the fixtures its body takes. */
export interface DeclaredTest {
  title: string;
  body: (fixtures: unknown) => Promise<unknown>;
}
/** What the stand-in notes while a file is loaded and its test runs. */
export interface Recorded {
  tests: DeclaredTest[];
  /** What runs after the test: the afterEach hooks that have a title. */
  hooks: (() => Promise<unknown>)[];
  titles: string[];
  skipped: string[];
  skippedTests: string[];
  soft: string[];
  limits: number[];
  timeout: number;
  /** Where the test is, as test.info().file says. */
  file: string;
}
/** A call that a test sent. */
export interface SentCall {
  method: string;
  url: string;
  headers: Record<string, unknown>;
  data: unknown;
}
/** The options a test gives a call. */
export interface CallOptions {
  method?: string;
  headers?: Record<string, unknown>;
  data?: unknown;
}
/** What a test gets for a call: a response, or whatever a test of the stand-in makes. */
export type Reply = (call: SentCall, index: number) => unknown;

let dir: string;

before(() => {
  dir = mkdtempSync(path.join(tmpdir(), "qadaddy-playwright-"));
  const standIn = path.join(dir, "node_modules/@playwright/test");
  mkdirSync(standIn, { recursive: true });
  writeFileSync(
    path.join(standIn, "package.json"),
    '{"type":"module","exports":"./index.js"}'
  );
  writeFileSync(path.join(standIn, "index.js"), STAND_IN);
});

after(() => rmSync(dir, { recursive: true, force: true }));

/** A response with this status and body: a JSON value, or text that is used as it is. */
export const answer = (status: number, body: unknown) => {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return {
    status: () => status,
    ok: () => status >= 200 && status < 300,
    text: () => Promise.resolve(text),
    json: (): Promise<unknown> => Promise.resolve(text).then(parse),
  };
};
/** Answers each request with what was recorded for it. */
export const asRecorded = (steps: Step[]): Reply => {
  const sent = steps.filter((step) => !step.leftOut);
  return (_call, index) =>
    answer(itemAt(sent, index).status, itemAt(sent, index).responseBody ?? "");
};

const setVariable = (name: string, value: string | undefined): void => {
  if (value === undefined) {
    Reflect.deleteProperty(process.env, name);
  } else {
    process.env[name] = value;
  }
};

/** Does `work` with `env`, and with none of VARIABLES that is not in it. After that process.env is as it was. */
const withEnv = async <T>(
  env: Record<string, string>,
  work: () => Promise<T>
): Promise<T> => {
  const previous = [...new Set([...VARIABLES, ...Object.keys(env)])].map(
    (name) => [name, process.env[name]] as const
  );
  for (const [name] of previous) {
    setVariable(name, env[name]);
  }
  try {
    return await work();
  } finally {
    for (const [name, value] of previous) {
      setVariable(name, value);
    }
  }
};

/**
 * Loads the file with `env` set and gives `work` what it noted: its tests, and later their steps. The tests run in `work`, because
 * after it process.env and globalThis are as they were.
 */
export const withLoaded = <T>(
  text: string,
  env: Record<string, string>,
  work: (recorded: Recorded) => Promise<T>,
  beside: Record<string, string> = {}
): Promise<T> => {
  const folder = path.join(dir, randomUUID());
  mkdirSync(folder);
  const file = path.join(folder, "chain.spec.mts");
  writeFileSync(file, text);
  for (const [name, content] of Object.entries(beside)) {
    writeFileSync(path.join(folder, name), content);
  }
  const recorded: Recorded = {
    tests: [],
    hooks: [],
    titles: [],
    skipped: [],
    skippedTests: [],
    soft: [],
    limits: [],
    timeout: 30_000,
    file,
  };
  return withEnv(env, async () => {
    Object.assign(globalThis, { recorded });
    try {
      await import(pathToFileURL(file).href);
      return await work(recorded);
    } finally {
      Reflect.deleteProperty(globalThis, "recorded");
    }
  });
};

interface Play {
  env?: Record<string, string>;
  reply: Reply;
  timeout?: number;
  /** When the time of the test is over, for a test that does not end before. */
  over?: Promise<unknown>;
  /** Files beside the test, by name. */
  beside?: Record<string, string>;
}

/**
 * Loads the file without a variable set, runs its test with `env`, and returns what it sent and how it ended. `reply(call, index)`
 * makes the response of each request. `timeout` is the time limit that the project sets. `hookError` is the failure after the test.
 */
export const play = (
  text: string,
  { env = {}, reply, timeout = 30_000, over, beside = {} }: Play
) => {
  const sent: SentCall[] = [];
  const send =
    (method: string) => async (url: string, options?: CallOptions) => {
      const call = {
        method: options?.method ?? method,
        url,
        headers: options?.headers ?? {},
        data: options?.data,
      };
      // as Playwright does
      for (const [name, value] of Object.entries(call.headers)) {
        if (typeof value !== "string") {
          throw new TypeError(
            `headers.${name}: expected string, got ${typeof value}`
          );
        }
      }
      sent.push(call);
      const answered = await reply(call, sent.length - 1);
      return answered;
    };
  const methods = ["get", "post", "put", "patch", "delete", "head"];
  const request = {
    ...Object.fromEntries(
      methods.map((name) => [name, send(name.toUpperCase())])
    ),
    fetch: send("GET"),
  };
  return withLoaded(
    text,
    {},
    async (recorded) => {
      recorded.timeout = timeout;
      const { tests, hooks, titles, skipped, limits } = recorded;
      return await withEnv(env, async () => {
        const body = failureOf(itemAt(tests, 0).body({ request }));
        const isLate = Symbol("late");
        const first = await Promise.race([
          body,
          over?.then(() => isLate) ?? body,
        ]);
        let hookError: unknown = null;
        for (const hook of hooks) {
          hookError ??= await failureOf(hook());
        }
        // Playwright does not stop the body of a test whose time is over.
        const error = first === isLate ? await body : first;
        return { tests, titles, skipped, limits, sent, error, hookError };
      });
    },
    beside
  );
};

// How a bash script with a clean-up ends: after Ctrl-C and other signals, and with which exit code. With each bash of this computer,
// because macOS still has version 3.2.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import nodePath from "node:path";
import { text as textOf } from "node:stream/consumers";
import { afterEach, test } from "node:test";

import type { Entry } from "../lib/types.ts";
import {
  cleaningScript,
  makeFolder,
  serve,
  skipOf,
  stopSites,
} from "./clean-up-run.ts";
import { CHAIN, OLD } from "./clean-up-shared.ts";
import { makeSite } from "./clean-up-site.ts";
import type { Rules } from "./clean-up-site.ts";
import { itemAt, there } from "./helpers.ts";
import { call } from "./unique-shared.ts";

afterEach(stopSites);

const STARTED_WITH = [`/rooms/${OLD}`];
const skip = skipOf("bash");
const SHELLS = ["bash", "/bin/bash"].filter(
  (shell) => spawnSync(shell, ["--version"]).error === undefined
);

/** The chain with a session cookie, so that the script has a folder with cookies to delete. */
const WITH_COOKIE: Entry[] = [
  call(0, "GET", "/csrf", {
    response: { data: { csrfToken: "marker-token-123456" } },
    responseHeaders: { "Set-Cookie": "sid=marker-1; Path=/; HttpOnly" },
  }),
  ...CHAIN.map((entry) => ({
    ...entry,
    request: {
      ...entry.request,
      headers: [
        ...(entry.request.headers ?? []),
        { name: "Cookie", value: "sid=marker-1" },
      ],
    },
  })),
];

interface Run {
  entries?: Entry[];
  marks?: number[];
  rules?: Rules;
  env?: Record<string, string>;
  /** Sends this signal, as a terminal does to all programs of the script, when the site gets a call that starts so. */
  signals?: Record<string, NodeJS.Signals>;
}
/** Runs the script in a process group of its own. `temporary` are the files that it left in the folder for such files. */
const runBash = async (
  shell: string,
  { entries = CHAIN, marks = [5, 6], rules = {}, signals = {}, env = {} }: Run
) => {
  const dir = makeFolder();
  const temporary = nodePath.join(dir, "tmp");
  mkdirSync(temporary);
  const file = nodePath.join(dir, "script.sh");
  writeFileSync(file, cleaningScript("bash", entries, marks));
  const site = makeSite(rules);
  let pid = 0;
  const base = await serve(site, {
    before: (sent) => {
      const signal = Object.entries(signals).find(([start]) =>
        sent.startsWith(start)
      )?.[1];
      if (signal !== undefined) {
        process.kill(-pid, signal);
      }
    },
  });
  const child = spawn(shell, [file], {
    detached: true,
    env: {
      ...env,
      PATH: process.env.PATH,
      TMPDIR: temporary,
      BASE_URL: base,
    },
  });
  pid = there(child.pid, "a process");
  const [said, [code]] = await Promise.all([
    textOf(child.stderr),
    once(child, "close"),
  ]);
  return {
    code,
    said,
    deletes: site.calls.filter((sent) => sent.startsWith("DELETE")),
    left: site.left(),
    temporary: readdirSync(temporary),
  };
};

for (const shell of SHELLS) {
  for (const [signal, code] of [
    ["SIGINT", 130],
    ["SIGTERM", 143],
    ["SIGHUP", 129],
  ] as const) {
    test(
      `${shell}: after ${signal} there is one clean-up, and the exit code is ${code}`,
      { skip },
      async () => {
        const ran = await runBash(shell, {
          entries: WITH_COOKIE,
          marks: [6, 7],
          signals: { "GET /rooms/": signal },
        });
        assert.equal(ran.code, code, ran.said);
        assert.equal(ran.deletes.length, 2, ran.said);
        assert.match(itemAt(ran.deletes, 0), /^DELETE \/assets\//u);
        assert.deepEqual(ran.left, STARTED_WITH);
        assert.deepEqual(ran.temporary, []);
      }
    );
  }

  test(
    `${shell}: a second Ctrl-C does not stop the clean-up and does not start another one`,
    { skip },
    async () => {
      const ran = await runBash(shell, {
        signals: { "GET /rooms/": "SIGINT", "DELETE /assets/": "SIGINT" },
      });
      assert.equal(ran.code, 130, ran.said);
      assert.equal(ran.deletes.length, 2, ran.said);
      assert.deepEqual(ran.left, STARTED_WITH);
    }
  );

  test(
    `${shell}: a Ctrl-C while the clean-up runs does not stop it, after a step that failed and after a chain that passed`,
    { skip },
    async () => {
      for (const [refuse, isPassed] of [
        [{ "GET /rooms/": 500 }, false],
        [{}, true],
      ] as const) {
        const ran = await runBash(shell, {
          rules: { refuse },
          signals: { "DELETE /assets/": "SIGINT" },
        });
        assert.equal(ran.code === 0, isPassed, ran.said);
        assert.notEqual(ran.code, 130);
        assert.equal(ran.deletes.length, 2, ran.said);
        assert.deepEqual(ran.left, STARTED_WITH);
        assert.deepEqual(ran.temporary, []);
      }
    }
  );

  test(
    `${shell}: the exit code of the chain stays, also when the clean-up fails`,
    { skip },
    async () => {
      const refuse = { "DELETE /": 500 };
      for (const rules of [
        { ids: ["room", null] },
        { refuse: { "GET /rooms/": 500 } },
      ]) {
        const without = await runBash(shell, { rules, marks: [] });
        const beside = await runBash(shell, {
          rules: { ...rules, refuse: { ...rules.refuse, ...refuse } },
        });
        assert.notEqual(without.code, 0);
        assert.equal(beside.code, without.code);
        assert.match(beside.said, /Not deleted: step 6/u);
      }
      const passed = await runBash(shell, {});
      assert.equal(passed.code, 0);
      const failed = await runBash(shell, { rules: { refuse } });
      assert.equal(failed.code, 1);
    }
  );

  test(
    `${shell}: the cookies are there until the clean-up has ended, and then no file is left`,
    { skip },
    async () => {
      for (const refuse of [{}, { "GET /rooms/": 500 }]) {
        const ran = await runBash(shell, {
          entries: WITH_COOKIE,
          marks: [6, 7],
          rules: { refuse },
        });
        assert.deepEqual(ran.left, STARTED_WITH);
        assert.deepEqual(ran.temporary, []);
      }
    }
  );

  test(
    `${shell}: an id that is in the environment is not sent`,
    { skip },
    async () => {
      const ran = await runBash(shell, {
        rules: { refuse: { "POST /rooms": 500 } },
        env: { KEPT_1: OLD, KEPT_1_URL: OLD, KEPT_2: OLD, KEPT_2_URL: OLD },
      });
      assert.deepEqual(ran.deletes, []);
      assert.deepEqual(ran.left, STARTED_WITH);
    }
  );
}

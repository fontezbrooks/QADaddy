// Builds the demo and starts `next start` for the spec files and the fixture recorder.
// Run as a script (`node tests/site.ts`) it only builds: `npm test` does that once, so
// the spec files, which run side by side, do not each write to .next.

import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { portOf, listening } from "../../extension/test/helpers.ts";

/** The site as it runs: its address, and a function that stops it. */
export interface Site {
  base: string;
  stop: () => Promise<void>;
}

const DEMO_DIR = fileURLToPath(new URL("..", import.meta.url));
const NEXT_BIN = path.join(DEMO_DIR, "node_modules/next/dist/bin/next");
const HOST = "127.0.0.1";
const READY_TIMEOUT_MS = 30_000;
const POLL_MS = 100;
// Signs session cookies for the test servers only.
const TEST_SECRET = "test-only-secret-not-used-anywhere-else";

const serverEnv = (dbFile: string, base: string): NodeJS.ProcessEnv => ({
  ...process.env,
  DATABASE_FILE: dbFile,
  BETTER_AUTH_SECRET: TEST_SECRET,
  BETTER_AUTH_URL: base,
});

/** Runs `next build`. The build never opens the database; `dbFile` only has to be a path. */
export const build = (
  dbFile = path.join(tmpdir(), "qadaddy-demo-build.db")
): void => {
  const result = spawnSync(process.execPath, [NEXT_BIN, "build"], {
    cwd: DEMO_DIR,
    env: serverEnv(dbFile, `http://${HOST}:3000`),
    encoding: "utf-8",
  });
  if (result.status !== 0) {
    throw new Error(`next build failed:\n${result.stdout}\n${result.stderr}`);
  }
};

export const freePort = async (): Promise<number> => {
  const probe = createServer();
  await listening(probe, HOST);
  const port = portOf(probe);
  const closed = once(probe, "close");
  probe.close();
  await closed;
  return port;
};

const isReady = async (address: string): Promise<boolean> => {
  try {
    const { ok } = await fetch(address);
    return ok;
  } catch {
    return false;
  }
};

/**
 * Starts `next start` on a free port with its own database file. Rejects if the server exits first.
 * `env` is added to the server's environment, e.g. `{ AUTH_RATE_LIMIT: 'off' }`.
 */
export const start = async (
  dbFile: string,
  env: NodeJS.ProcessEnv = {}
): Promise<Site> => {
  const port = await freePort();
  const base = `http://${HOST}:${port}`;
  const child = spawn(
    process.execPath,
    [NEXT_BIN, "start", "-H", HOST, "-p", String(port)],
    {
      cwd: DEMO_DIR,
      env: { ...serverEnv(dbFile, base), ...env },
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  child.stderr.on("data", (chunk) => {
    output += chunk;
  });
  const exited = once(child, "exit");
  const stop = async (): Promise<void> => {
    child.kill();
    await exited;
  };

  const deadline = Date.now() + READY_TIMEOUT_MS;
  for (;;) {
    if (child.exitCode !== null) {
      throw new Error(`Server exited with code ${child.exitCode}:\n${output}`);
    }
    if (Date.now() > deadline) {
      await stop();
      throw new Error(
        `Server was not ready after ${READY_TIMEOUT_MS} ms:\n${output}`
      );
    }
    if (await isReady(`${base}/sign-in`)) {
      return { base, stop };
    }
    await sleep(POLL_MS);
  }
};

if (process.argv[1] === import.meta.filename && !process.env.SKIP_BUILD) {
  build();
}

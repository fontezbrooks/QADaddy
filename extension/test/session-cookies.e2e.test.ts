// End-to-end: the scripts of a recording whose session the browser had run against a local server with no variable of QADaddy set, and send
// that session. Nobody copies a cookie by hand.

import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { promisify } from "node:util";

import { GENERATORS, chainOf, valuesOf } from "../lib/recording.ts";
import { failureOf, listening, portOf } from "./helpers.ts";
import { CASES } from "./session-shared.ts";

const run = promisify(execFile);

const hasTool = (tool: string): boolean => {
  try {
    execFileSync(tool, ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};
const missingTools = ["bash", "curl", "jq"].filter((tool) => !hasTool(tool));
const noBash =
  missingTools.length > 0 ? `needs ${missingTools.join(", ")}` : false;

let server: Server;
let dir: string;
let cookies: string[] = [];

before(async () => {
  server = createServer(async (request, response) => {
    for await (const chunk of request) {
      void chunk;
    }
    cookies = [...cookies, request.headers.cookie ?? ""];
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end('{"ok":true}');
  });
  await listening(server);
  dir = mkdtempSync(nodePath.join(tmpdir(), "qadaddy-session-e2e-"));
});

beforeEach(() => {
  cookies = [];
});

after(() => {
  rmSync(dir, { recursive: true, force: true });
  server.close();
  server.closeAllConnections();
});

// The environment of this process without a single variable of QADaddy: the script must find the session by itself.
const bareEnvironment = (): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !name.startsWith("QADADDY_") && !name.startsWith("BASE_URL")
    )
  ),
  BASE_URL: `http://127.0.0.1:${portOf(server)}`,
});

const SCRIPTS = [
  {
    language: "typescript",
    file: "chain.mts",
    command: process.execPath,
    skip: false,
  },
  { language: "bash", file: "chain.sh", command: "bash", skip: noBash },
] as const;

for (const { what, name, value, recording } of CASES) {
  for (const { language, file, command, skip } of SCRIPTS) {
    test(
      `when ${what}, the ${language} script with Redact secrets off sends that session with nothing set`,
      {
        skip,
      },
      async () => {
        const { steps, activeLinks } = chainOf(recording);
        const folder = mkdtempSync(nodePath.join(dir, `${language}-`));
        const path = nodePath.join(folder, file);
        writeFileSync(
          path,
          GENERATORS[language](steps, activeLinks, { redact: false })
        );

        await run(command, [path], { env: bareEnvironment(), cwd: folder });

        assert.deepEqual(cookies, [`${name}=${value}`, `${name}=${value}`]);
      }
    );
  }
}

const FILE = "qadaddy.postman_environment.json";

for (const { what, name, value, recording } of CASES) {
  for (const { language, file, command, skip } of SCRIPTS) {
    // The script with Redact secrets on, and the file of saved values beside it when `withValues`.
    const written = (withValues: boolean): string => {
      const { steps, activeLinks } = chainOf(recording);
      const folder = mkdtempSync(nodePath.join(dir, `${language}-`));
      const path = nodePath.join(folder, file);
      writeFileSync(
        path,
        GENERATORS[language](steps, activeLinks, {
          redact: true,
          readsValues: true,
        })
      );
      if (withValues) {
        writeFileSync(
          nodePath.join(folder, FILE),
          valuesOf(recording)?.text ?? ""
        );
      }
      return path;
    };

    test(
      `when ${what}, the ${language} script with Redact secrets on reads the session from ${FILE} beside it`,
      {
        skip,
      },
      async () => {
        await run(command, [written(true)], {
          env: bareEnvironment(),
          cwd: tmpdir(),
        });

        assert.deepEqual(cookies, [`${name}=${value}`, `${name}=${value}`]);
      }
    );

    test(
      `when ${what}, the ${language} script with Redact secrets on takes QADADDY_COOKIE from the environment before the file`,
      {
        skip,
      },
      async () => {
        await run(command, [written(true)], {
          env: { ...bareEnvironment(), QADADDY_COOKIE: `${name}=from-env` },
        });

        assert.deepEqual(cookies, [`${name}=from-env`, `${name}=from-env`]);
      }
    );

    test(
      `when ${what}, the ${language} script with Redact secrets on and no file stops before it sends anything, and names the file`,
      {
        skip,
      },
      async () => {
        const failed = String(
          await failureOf(
            run(command, [written(false)], { env: bareEnvironment() })
          )
        );

        assert.match(failed, /QADADDY_COOKIE/u);
        assert.ok(failed.includes(FILE));
        assert.deepEqual(cookies, []);
      }
    );
  }
}

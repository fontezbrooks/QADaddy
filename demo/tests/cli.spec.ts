// The command line tool (cli/qadaddy.ts) with the real Playwright, against the built site: recordings saved
// without their secrets are run as a CI job runs them. What it says about wrong calls is in cli/test/cli.test.ts.
// Needs no browser. Run alone:
//   node --test tests/cli.spec.ts

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { request as httpRequest } from "node:http";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, before, after } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { fromHar, toHar } from "../../extension/lib/recording.ts";
import type { Entry } from "../../extension/lib/types.ts";
import {
  get,
  portOf,
  recordOf,
  there,
  listening,
  closeServer,
} from "../../extension/test/helpers.ts";
import { changedSite, filesUnder, listen } from "./proxy.ts";
import { build, start } from "./site.ts";
import type { Site } from "./site.ts";

const CLI = fileURLToPath(
  new URL("../../dist/cli/qadaddy.js", import.meta.url)
);
const NODE_MODULES = fileURLToPath(new URL("../node_modules", import.meta.url));
const CHAINS = ["csrf", "api-key", "share", "action"];
// The seeded user's password. Local test credentials, printed in the README; not a secret.
const PASSWORD = "demo-password";
const ID_OR_TOKEN = /[0-9a-f]{8}-[0-9a-f-]{27}|[A-Za-z0-9]{32,}/gu;
const UUID = /^[0-9a-f]{8}-[0-9a-f-]{27}$/u;
const POLL_MS = 100;
const START_MS = 15_000;
// Nothing of the caller's shell may stand in for a value the test should ask for, or change what Playwright prints.
const {
  QADADDY_COOKIE: ignoredCookie,
  QADADDY_EMAIL: ignoredEmail,
  QADADDY_PASSWORD: ignoredPassword,
  BASE_URL: ignoredBase,
  CI: ignoredCi,
  ...cleanEnv
} = process.env;

let dir: string;
let app: Site;

before(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "qadaddy-cli-e2e-"));
  if (!process.env.SKIP_BUILD) {
    build();
  }
  app = await start(path.join(dir, "cli.db"), { AUTH_RATE_LIMIT: "off" });
});

after(async () => {
  await app?.stop();
  rmSync(dir, { recursive: true, force: true });
});

const recorded = (chain: string): string =>
  readFileSync(
    new URL(
      `../../extension/test/fixtures/demo-${chain}-chain.har.json`,
      import.meta.url
    ),
    "utf-8"
  );

/** A project with Playwright and the recordings as the panel saves them. */
const makeProject = (): string => {
  const folder = path.join(dir, randomUUID());
  mkdirSync(path.join(folder, "recordings"), { recursive: true });
  symlinkSync(NODE_MODULES, path.join(folder, "node_modules"));
  writeFileSync(path.join(folder, "package.json"), '{"private":true}');
  for (const chain of CHAINS) {
    writeFileSync(
      path.join(folder, `recordings/${chain}.har.json`),
      toHar(fromHar(recorded(chain)), { version: "0.1.0" }).text
    );
  }
  return folder;
};

interface Ended {
  code: number | null;
  printed: string;
}

/** Starts the tool in `folder`. `ended` gives its exit code and what it printed. */
const startRun = (
  folder: string,
  args: string[],
  env: NodeJS.ProcessEnv
): { child: ChildProcess; ended: Promise<Ended> } => {
  const child = spawn(process.execPath, [CLI, "run", ...args], {
    cwd: folder,
    env: { ...cleanEnv, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let printed = "";
  child.stdout.on("data", (chunk) => {
    printed += chunk;
  });
  child.stderr.on("data", (chunk) => {
    printed += chunk;
  });
  const end = async (): Promise<Ended> => {
    await once(child, "close");
    return { code: child.exitCode, printed };
  };
  return { child, ended: end() };
};
const runTool = (
  folder: string,
  args: string[],
  env: NodeJS.ProcessEnv
): Promise<Ended> => startRun(folder, args, env).ended;

const ALL = CHAINS.map((chain) => `recordings/${chain}.har.json`);
const isForAi = (file: string): boolean => file.endsWith(".failure.md");
const writtenIn = (
  folder: string,
  isWanted: (file: string) => boolean = () => true
): string =>
  filesUnder(path.join(folder, ".qadaddy"))
    .filter(isWanted)
    .map((file) => readFileSync(file, "utf-8"))
    .join("\n");

test("four cleaned recordings run twice with only QADADDY_PASSWORD and BASE_URL set, and leave no secret on disk", async () => {
  const folder = makeProject();
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const { code, printed } = await runTool(folder, ALL, {
      QADADDY_PASSWORD: PASSWORD,
      BASE_URL: app.base,
    });

    assert.equal(code, 0, printed);
    assert.match(printed, /4 passed/u);
  }

  const written = writtenIn(folder);
  assert.ok(!written.includes(PASSWORD));
  assert.doesNotMatch(written, /[0-9a-f]{64}|session_token/u);
});

test("a changed answer ends with code 1, names the recording, the step and the field, and no secret is printed or written, and ids only in the file for an AI tool", async () => {
  const folder = makeProject();
  const proxy = await changedSite(app, (call, json) =>
    call.method === "POST" && call.url === "/api/rooms"
      ? {
          data: {
            ...recordOf(get(json, "data"), "the new room"),
            assetIds: "none",
          },
        }
      : json
  );
  try {
    const { code, printed } = await runTool(
      folder,
      ["recordings/csrf.har.json"],
      { QADADDY_PASSWORD: PASSWORD, BASE_URL: proxy.base }
    );

    assert.equal(code, 1, printed);
    assert.match(printed, /csrf\.spec\.ts.*› 10\. POST \/api\/rooms/u);
    assert.match(printed, /"data\.assetIds is string, recorded as list"/u);
    const given = new Set(proxy.answers.join("\n").match(ID_OR_TOKEN));
    assert.ok(given.size >= 4);
    const all = printed + writtenIn(folder, (file) => !isForAi(file));
    for (const value of [...given, PASSWORD]) {
      assert.ok(!all.includes(value), `${value} is printed or written`);
    }
    // This one shows the answer, and the ids in it tell which record is meant.
    const forAi = writtenIn(folder, isForAi);
    const secrets = [...given].filter((value) => !UUID.test(value));
    assert.ok(forAi !== "" && secrets.length > 0);
    for (const value of [...secrets, PASSWORD]) {
      assert.ok(!forAi.includes(value), `${value} is in the file`);
    }
  } finally {
    await proxy.stop();
  }
});

test("a wrong password ends with code 1 and is neither printed nor written; a missing one is asked for", async () => {
  const folder = makeProject();

  const wrong = await runTool(folder, ["recordings/csrf.har.json"], {
    QADADDY_PASSWORD: "wrong-password",
    BASE_URL: app.base,
  });
  const missing = await runTool(folder, ["recordings/csrf.har.json"], {
    BASE_URL: app.base,
  });

  assert.equal(wrong.code, 1);
  assert.match(wrong.printed, /The server answered 401/u);
  assert.doesNotMatch(wrong.printed + writtenIn(folder), /wrong-password/u);
  assert.equal(missing.code, 1);
  assert.match(
    missing.printed,
    /Set the QADADDY_PASSWORD environment variable/u
  );
});

test('what follows "--" goes to Playwright: a JUnit report names each recording', async () => {
  const folder = makeProject();

  const { code, printed } = await runTool(
    folder,
    [...ALL.slice(0, 2), "--", "--reporter=junit"],
    { QADADDY_PASSWORD: PASSWORD, BASE_URL: app.base }
  );

  assert.equal(code, 0, printed);
  assert.match(printed, /^<testsuites [^>]*tests="2" failures="0"/mu);
  for (const name of ["csrf", "api-key"]) {
    assert.match(
      printed,
      new RegExp(`<testsuite name="${name}\\.spec\\.ts"`, "u")
    );
  }
});

/** The running processes as { pid: parent pid }. */
const processes = (): Record<string, string | undefined> =>
  Object.fromEntries(
    execFileSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf-8" })
      .trim()
      .split("\n")
      .map((line) => line.trim().split(/\s+/u))
  );
/** The processes that `pid` started, and those that they started. */
const startedBy = (pid: number | string, all = processes()): string[] => {
  const children = Object.keys(all).filter(
    (child) => all[child] === String(pid)
  );
  return children.flatMap((child) => [child, ...startedBy(child, all)]);
};

/** The demo site behind a certificate of its own, as a company puts one before every site. Nobody trusts it unless told to. */
const behindOwnCertificate = async (
  folder: string
): Promise<Site & { cert: string }> => {
  const [key, cert] = [
    path.join(folder, "key.pem"),
    path.join(folder, "cert.pem"),
  ];
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "2",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=DNS:localhost",
      "-keyout",
      key,
      "-out",
      cert,
    ],
    { stdio: "ignore" }
  );
  const { hostname, port, host } = new URL(app.base);
  const server = createServer(
    { key: readFileSync(key), cert: readFileSync(cert) },
    (request, response) => {
      const headers = {
        ...request.headers,
        host,
        ...(request.headers.origin ? { origin: app.base } : {}),
      };
      request.pipe(
        httpRequest(
          {
            hostname,
            port,
            path: there(request.url, "an address"),
            method: there(request.method, "a method"),
            headers,
          },
          (answer) => {
            response.writeHead(
              there(answer.statusCode, "a status"),
              answer.headers
            );
            answer.pipe(response);
          }
        )
      );
    }
  );
  await listening(server, "localhost");
  return {
    base: `https://localhost:${portOf(server)}`,
    cert,
    stop: () => closeServer(server),
  };
};

test("behind a certificate that Node does not trust every run fails and says why, and passes once Node is told to trust it", async () => {
  const folder = makeProject();
  const site = await behindOwnCertificate(folder);
  const run = (args: string[], env: NodeJS.ProcessEnv = {}) =>
    startRun(folder, [...args, "recordings/csrf.har.json"], {
      QADADDY_PASSWORD: PASSWORD,
      BASE_URL: site.base,
      NODE_USE_SYSTEM_CA: "",
      NODE_OPTIONS: "",
      ...env,
    }).ended;
  try {
    for (const args of [[], ["--refusals"]]) {
      const { code, printed } = await run(args);
      assert.equal(code, 1, printed);
      assert.match(printed, /self[- ]signed certificate/u);
      assert.match(
        printed,
        /\nqadaddy: Node does not trust the certificate of localhost:\d+, so no call got through to it\. .*NODE_EXTRA_CA_CERTS=<file>.*\n$/u
      );
      const trusted = await run(args, { NODE_EXTRA_CA_CERTS: site.cert });
      assert.equal(trusted.code, 0, trusted.printed);
      assert.doesNotMatch(trusted.printed, /certificate/u);
    }
  } finally {
    await site.stop();
  }
});

const calls = (count: number): Entry[] =>
  Array.from({ length: count }, (_, at) => ({
    startedDateTime: new Date(Date.UTC(2026, 11, 14, 18, 0, at)).toISOString(),
    time: 5,
    request: {
      method: "GET",
      url: `http://localhost:3000/api/things?at=${at}`,
      headers: [],
    },
    response: {
      status: 200,
      headers: [],
      content: { mimeType: "application/json", text: '{"ok":true}' },
    },
  }));

test("a recording of more than 30 calls gets more time than Playwright gives a test, and a short one does not", async () => {
  const slow = await listen((_call, response) =>
    setTimeout(
      () =>
        response
          .writeHead(200, { "Content-Type": "application/json" })
          .end('{"ok":true}'),
      100
    )
  );
  const folder = makeProject();
  try {
    // The time limit stands in for the 30 seconds of Playwright: 30 answers alone take longer than it.
    for (const [count, wanted] of [
      [30, 1],
      [31, 0],
    ] as const) {
      writeFileSync(
        path.join(folder, "long.har.json"),
        JSON.stringify({ log: { entries: calls(count) } })
      );
      const { code, printed } = await startRun(
        folder,
        ["long.har.json", "--", "--timeout=2000"],
        { BASE_URL: slow.base }
      ).ended;
      assert.equal(code, wanted, printed);
    }
  } finally {
    await slow.stop();
  }
});

test(
  "a stop in the middle of a run ends Playwright and its worker too",
  { skip: process.platform === "win32" ? "needs ps" : false },
  async () => {
    const folder = makeProject();
    // never answers, so the run hangs at step 1
    const silent = await listen(() => {});
    try {
      const { child, ended } = startRun(folder, ["recordings/csrf.har.json"], {
        QADADDY_PASSWORD: PASSWORD,
        BASE_URL: silent.base,
      });
      for (
        const deadline = Date.now() + START_MS;
        silent.received.length === 0 && Date.now() < deadline;
      ) {
        await sleep(POLL_MS);
      }
      assert.equal(silent.received.length, 1);

      const started = startedBy(there(child.pid, "the number of the process"));
      assert.ok(started.length >= 2, "Playwright and its worker run");
      child.kill("SIGINT");
      const { code, printed } = await ended;

      assert.equal(code, 130, printed);
      assert.match(printed, /1 interrupted/u);
      const left = processes();
      assert.deepEqual(
        started.filter((pid) => left[pid] !== undefined),
        [],
        "none of them is left"
      );
      assert.ok(!(printed + writtenIn(folder)).includes(PASSWORD));
      assert.ok(existsSync(path.join(folder, ".qadaddy/csrf.spec.ts")));
    } finally {
      await silent.stop();
    }
  }
);

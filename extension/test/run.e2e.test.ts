// End-to-end: a generated script is started the way its own run line says, with the lowest Node version it
// names, against a local server that asks for a bearer token. Covers a token that expired since the recording.

import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { test, before, beforeEach, after } from "node:test";
import { promisify } from "node:util";

import {
  LOWEST_NODE,
  generateBash,
  generateTypeScript,
  howToRun,
} from "../lib/codegen.ts";
import { correlate } from "../lib/correlate.ts";
import type { Link, Output, Step } from "../lib/types.ts";
import {
  get,
  jwt,
  loadWriteSteps,
  portOf,
  text,
  there,
  withToken,
} from "./helpers.ts";

// The server runs in this process, so child processes must be async or they would deadlock it.
const run = promisify(execFile);
const HOUR = 3600;
const now = Math.floor(Date.now() / 1000);
const EXPIRED_AT = Date.UTC(2026, 0, 2, 3, 4, 5) / 1000;
const EXPIRED = `Bearer ${jwt({ sub: "sam", exp: EXPIRED_AT })}`;
const VALID = `Bearer ${jwt({ sub: "sam", exp: now + HOUR })}`;
const NOT_ALLOWED = `Bearer ${jwt({ sub: "guest", exp: now + HOUR })}`;

// The lowest Node the script names: this one, the one nvm installed, or the one in LOWEST_NODE_BIN.
const lowest = `v${LOWEST_NODE}.0`;
const lowestNode =
  process.env.LOWEST_NODE_BIN ??
  (process.version === lowest
    ? process.execPath
    : path.join(
        process.env.NVM_DIR ?? path.join(homedir(), ".nvm"),
        "versions/node",
        lowest,
        "bin/node"
      ));
const noLowestNode = existsSync(lowestNode)
  ? false
  : `needs Node ${lowest}: nvm install ${LOWEST_NODE}.0, or set LOWEST_NODE_BIN`;
const missingTools = ["bash", "curl", "jq"].filter((tool) => {
  try {
    execFileSync(tool, ["--version"], { stdio: "ignore" });
    return false;
  } catch {
    return true;
  }
});
const noTools =
  missingTools.length > 0 ? `needs ${missingTools.join(", ")}` : false;

interface Call {
  url: string | undefined;
  authorization: string | undefined;
  body: string;
}

let server: Server;
let base: string;
let dir: string;
let received: Call[] = [];

const answer = ({
  url,
  authorization,
}: Call): [status: number, body: unknown] => {
  if (authorization === NOT_ALLOWED) {
    return [403, { error: "Not allowed" }];
  }
  if (authorization !== VALID) {
    return [401, { error: "Unauthorized" }];
  }
  return [201, { data: { id: randomUUID(), url } }];
};

before(async () => {
  server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) {
      chunks.push(chunk);
    }
    const call = {
      url: request.url,
      authorization: request.headers.authorization,
      body: Buffer.concat(chunks).toString(),
    };
    received = [...received, call];
    const [status, body] = answer(call);
    response
      .writeHead(status, { "Content-Type": "application/json" })
      .end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${portOf(server)}`;
  dir = mkdtempSync(path.join(tmpdir(), "qadaddy-run-e2e-"));
});

beforeEach(() => {
  received = [];
});

after(() => {
  rmSync(dir, { recursive: true, force: true });
  server.close();
  server.closeAllConnections();
});

/** Saves the script under the name its run command uses, in a folder with this package.json, and starts it with that command. */
interface Start {
  language: Output;
  generate: (steps: Step[], links: Link[]) => string;
  node: string;
  token: string;
  packageJson?: string | null;
}

const start = async ({
  language,
  generate,
  node,
  token,
  packageJson = null,
}: Start) => {
  const folder = path.join(dir, randomUUID());
  mkdirSync(folder);
  if (packageJson !== null) {
    writeFileSync(path.join(folder, "package.json"), packageJson);
  }
  const steps = withToken(loadWriteSteps(), EXPIRED);
  const { links } = correlate(steps);
  const { file, command } = there(
    howToRun(language, steps, links),
    "how to run the script"
  );
  const script = generate(steps, links);
  writeFileSync(path.join(folder, file), script);
  const typed = command.replace(
    "QADADDY_AUTHORIZATION='...'",
    `QADADDY_AUTHORIZATION='${token}'`
  );
  assert.notEqual(typed, command, "the command has a place for the token");
  const env = {
    ...process.env,
    BASE_URL: base,
    PATH: `${path.dirname(node)}${path.delimiter}${process.env.PATH}`,
  };
  const result: unknown = await run("sh", ["-c", typed], {
    cwd: folder,
    env,
  }).then(
    (output) => ({ ...output, code: 0 }),
    (error: unknown) => error
  );
  const [stdout, stderr] = [
    text(get(result, "stdout"), "its output"),
    text(get(result, "stderr"), "its errors"),
  ];
  return {
    code: get(result, "code"),
    stdout,
    stderr,
    script,
    printed: `${stdout}${stderr}`,
  };
};

const LANGUAGES: [
  name: string,
  options: Omit<Start, "token" | "packageJson">,
  skip: string | false,
][] = [
  [
    `TypeScript on Node ${lowest}`,
    { language: "typescript", generate: generateTypeScript, node: lowestNode },
    noLowestNode,
  ],
  [
    `TypeScript on this Node (${process.version})`,
    {
      language: "typescript",
      generate: generateTypeScript,
      node: process.execPath,
    },
    false,
  ],
  [
    "bash",
    { language: "bash", generate: generateBash, node: process.execPath },
    noTools,
  ],
];

for (const [name, options, skip] of LANGUAGES) {
  for (const [folder, packageJson] of [
    ["no package.json", null],
    ["a CommonJS package.json", '{"type":"commonjs"}'],
    ["an ES module package.json", '{"type":"module"}'],
  ] satisfies [string, string | null][]) {
    test(
      `${name}: the run command of the script starts it in a folder with ${folder}`,
      { skip },
      async () => {
        const { code, stderr } = await start({
          ...options,
          token: VALID,
          packageJson,
        });

        assert.equal(code, 0, stderr);
        assert.equal(received.length, 3);
        assert.ok(
          received.every(({ authorization }) => authorization === VALID)
        );
        assert.doesNotMatch(stderr, /warning/iu);
      }
    );
  }

  test(
    `${name}: a refused token that expired is named with its time and the way to pass a new one, and is not printed`,
    { skip },
    async () => {
      const { code, stderr, printed, script } = await start({
        ...options,
        token: EXPIRED,
      });

      assert.equal(code, 1);
      assert.equal(
        received.length,
        1,
        "the chain stops at the refused request"
      );
      assert.match(stderr, /401/u);
      assert.match(stderr, /Unauthorized/u);
      assert.ok(
        stderr.includes(
          "The token in QADADDY_AUTHORIZATION expired at 2026-01-02T03:04:05Z."
        ),
        stderr
      );
      assert.match(
        stderr,
        /QADADDY_AUTHORIZATION='Bearer <new token>' (?:node chain\.mts|bash chain\.sh)/u
      );
      for (const part of EXPIRED.replace("Bearer ", "").split(".")) {
        assert.ok(!printed.includes(part), "no part of the token is printed");
        assert.ok(
          !script.includes(part),
          "no part of the token is in the script"
        );
      }
    }
  );

  for (const [reason, token] of [
    ["has not expired", NOT_ALLOWED],
    ["is not a JWT", "Bearer opaque-token-123"],
  ] satisfies [string, string][]) {
    test(
      `${name}: a refused token that ${reason} is not said to have expired`,
      { skip },
      async () => {
        const { code, stderr, printed } = await start({ ...options, token });

        assert.equal(code, 1);
        assert.match(stderr, /40[13]/u);
        assert.doesNotMatch(stderr, /expired|jq:/u);
        assert.ok(!printed.includes(token.replace("Bearer ", "")));
      }
    );
  }
}

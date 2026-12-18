// End-to-end: the TypeScript and the bash script of a recording are started as a person starts them, against a local server that
// writes down what it gets. So these tests say what a script does, and none of its names. How a script looks, byte for byte, is in
// script-hashes.test.ts.

import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingHttpHeaders, Server } from "node:http";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { test, before, beforeEach, after } from "node:test";
import { promisify } from "node:util";

import { generateBash, generateTypeScript } from "../lib/codegen.ts";
import { correlate } from "../lib/correlate.ts";
import type { Link, Step } from "../lib/types.ts";
import {
  get,
  itemAt,
  loadWriteSteps,
  makeStep,
  parse,
  portOf,
  recordOf,
  responseId,
  text,
} from "./helpers.ts";

const API = "https://api.test";
const FILES = "https://files.test";
// in the recording of the demo page
const RECORDED_TOKEN = "Bearer demo-token";
const JSON_TYPE = { name: "Content-Type", value: "application/json" };

const missingTools = ["bash", "curl", "jq"].filter((tool) => {
  try {
    execFileSync(tool, ["--version"], { stdio: "ignore" });
    return false;
  } catch {
    return true;
  }
});

interface Received {
  method: string | undefined;
  path: string | undefined;
  headers: IncomingHttpHeaders;
  body: string;
}

let server: Server;
let base: string;
let dir: string;
let received: Received[] = [];
let answers: unknown[] = [];

before(async () => {
  server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) {
      chunks.push(chunk);
    }
    received = [
      ...received,
      {
        method: request.method,
        path: request.url,
        headers: request.headers,
        body: Buffer.concat(chunks).toString(),
      },
    ];
    response
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify(answers[received.length - 1] ?? {}));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${portOf(server)}`;
  dir = mkdtempSync(nodePath.join(tmpdir(), "qadaddy-codegen-e2e-"));
});

beforeEach(() => {
  received = [];
  answers = [];
});

after(() => {
  rmSync(dir, { recursive: true, force: true });
  server.close();
  server.closeAllConnections();
});

type Generate = (
  steps: Step[],
  links: Link[],
  options: { redact: boolean }
) => string;
interface Start {
  env?: Record<string, string>;
  redact?: boolean;
  replies?: unknown[];
}

/** Starts the script of `steps` with no other variable than those in `env`, on a server that answers with `replies`, one after the other. */
const start = async (
  generate: Generate,
  command: string[],
  steps: Step[],
  { env = { BASE_URL: base }, redact = true, replies = [] }: Start = {}
) => {
  const script = generate(steps, correlate(steps).links, { redact });
  // bash does not look at the name
  const file = nodePath.join(dir, `${randomUUID()}.mts`);
  writeFileSync(file, script, { mode: 0o755 });
  answers = replies;
  const [program, ...args] = [...command, file];
  const ended: unknown = await promisify(execFile)(
    text(program, "the program"),
    args,
    { env: { PATH: process.env.PATH, ...env } }
  ).then(
    (output) => ({ ...output, code: 0 }),
    (error: unknown) => error
  );
  return {
    script,
    code: get(ended, "code"),
    stdout: text(get(ended, "stdout"), "its output"),
    stderr: text(get(ended, "stderr"), "its errors"),
  };
};

// The demo page made a clock, then a room, then put the clock into the room.
const [CLOCK, ROOM] = [
  "0c0c0c0c-1111-4222-8333-444444444444",
  "0d0d0d0d-1111-4222-8333-444444444444",
];
const MADE = [
  { data: { id: CLOCK } },
  { data: { id: ROOM } },
  { data: { id: ROOM, assetIds: [CLOCK] } },
];

const LANGUAGES: [
  language: string,
  generate: Generate,
  command: string[],
  skip: string | false,
][] = [
  ["TypeScript", generateTypeScript, [process.execPath], false],
  // started by its first line
  [
    "bash",
    generateBash,
    [],
    missingTools.length > 0 ? `needs ${missingTools.join(", ")}` : false,
  ],
];
for (const [language, generate, command, skip] of LANGUAGES) {
  test(
    `${language}: the calls are sent in the order of the recording, each with its method, its content type and its body`,
    { skip },
    async () => {
      const steps = loadWriteSteps();

      const { code, stderr } = await start(generate, command, steps, {
        env: { BASE_URL: base, QADADDY_AUTHORIZATION: "Bearer live" },
        replies: MADE,
      });

      assert.equal(code, 0, stderr);
      assert.deepEqual(
        received.map(({ method, headers }) => [
          method,
          headers["content-type"],
        ]),
        Array(3).fill(["POST", "application/json"])
      );
      assert.deepEqual(
        received.slice(0, 2).map(({ path, body }) => [path, parse(body)]),
        [
          [
            "/api/assets",
            { type: "clock", name: "Lobby clock", timezone: "America/Chicago" },
          ],
          ["/api/rooms", { name: "Boardroom" }],
        ]
      );
    }
  );

  test(
    `${language}: a later call sends the ids that the earlier ones got in this run, in its address and in its body`,
    { skip },
    async () => {
      const steps = loadWriteSteps();

      await start(generate, command, steps, {
        env: { BASE_URL: base, QADADDY_AUTHORIZATION: "Bearer live" },
        replies: MADE,
      });

      const last = itemAt(received, 2);
      assert.deepEqual(
        [last.path, parse(last.body)],
        [`/api/rooms/${ROOM}/assets`, { assetId: CLOCK }]
      );
      assert.notEqual(
        CLOCK,
        responseId(itemAt(steps, 0)),
        "the recording had another id"
      );
    }
  );

  test(
    `${language}: a token is read from its variable and sent with each call`,
    { skip },
    async () => {
      await start(generate, command, loadWriteSteps(), {
        env: { BASE_URL: base, QADADDY_AUTHORIZATION: "Bearer live" },
        replies: MADE,
      });

      assert.deepEqual(
        received.map(({ headers }) => headers.authorization),
        Array(3).fill("Bearer live")
      );
    }
  );

  test(
    `${language}: without the variable of a token nothing is sent, and the message names the variable`,
    { skip },
    async () => {
      const { code, stderr } = await start(
        generate,
        command,
        loadWriteSteps(),
        { replies: MADE }
      );

      assert.notEqual(code, 0);
      assert.equal(received.length, 0);
      assert.match(
        stderr,
        /Set (?:the )?QADADDY_AUTHORIZATION .*\(its recorded value was redacted\)/u
      );
    }
  );

  test(
    `${language}: the ${language === "bash" ? "answer to the last call is" : "answers to all calls are"} printed`,
    { skip },
    async () => {
      const { stdout } = await start(generate, command, loadWriteSteps(), {
        env: { BASE_URL: base, QADADDY_AUTHORIZATION: "Bearer live" },
        replies: MADE,
      });

      const printed = parse(stdout);
      if (language === "bash") {
        assert.deepEqual(printed, MADE[2]);
      } else {
        assert.deepEqual(Object.values(recordOf(printed, "the answers")), MADE);
      }
    }
  );

  test(
    `${language}: without a base URL the calls go to the addresses of the recording`,
    { skip },
    async () => {
      const other = base.replace("127.0.0.1", "localhost");

      await start(
        generate,
        command,
        [makeStep({ url: `${base}/a` }), makeStep({ url: `${other}/b` })],
        { env: {} }
      );

      assert.deepEqual(
        received.map(({ headers, path }) => `http://${headers.host}${path}`),
        [`${base}/a`, `${other}/b`]
      );
    }
  );

  test(
    `${language}: each address of the recording has a base URL of its own`,
    { skip },
    async () => {
      await start(
        generate,
        command,
        [makeStep({ url: `${API}/a` }), makeStep({ url: `${FILES}/b` })],
        { env: { BASE_URL: `${base}/api`, BASE_URL_2: `${base}/files` } }
      );

      assert.deepEqual(
        received.map(({ path }) => path),
        ["/api/a", "/files/b"]
      );
    }
  );

  test(
    `${language}: with the secrets kept the recorded token is sent when no variable is set`,
    { skip },
    async () => {
      const { code } = await start(generate, command, loadWriteSteps(), {
        redact: false,
        replies: MADE,
      });

      assert.equal(code, 0);
      assert.deepEqual(
        received.map(({ headers }) => headers.authorization),
        Array(3).fill(RECORDED_TOKEN)
      );
    }
  );

  test(
    `${language}: with the secrets kept a variable that is set goes before the recorded token`,
    { skip },
    async () => {
      await start(generate, command, loadWriteSteps(), {
        redact: false,
        env: { BASE_URL: base, QADADDY_AUTHORIZATION: "Bearer live" },
        replies: MADE,
      });

      assert.deepEqual(
        received.map(({ headers }) => headers.authorization),
        Array(3).fill("Bearer live")
      );
    }
  );

  test(
    `${language}: with the secrets kept those in the query and in the body are sent as recorded, with a space and a quote in them`,
    { skip },
    async () => {
      const steps = [
        makeStep({
          method: "POST",
          url: `${API}/login?token=q%201`,
          body: { password: "it's" },
        }),
      ];

      const { code } = await start(generate, command, steps, { redact: false });

      assert.equal(code, 0);
      assert.deepEqual(
        received.map(({ path, body }) => [path, parse(body)]),
        [["/login?token=q%201", { password: "it's" }]]
      );
    }
  );

  test(
    `${language}: a body with quotes, backticks and \${ in it arrives as it was recorded`,
    { skip },
    async () => {
      const body = { note: `it's \`new\` "\${x}" $(id)` };

      await start(generate, command, [
        makeStep({ method: "POST", url: `${API}/orders`, body }),
      ]);

      assert.deepEqual(
        received.map((call) => parse(call.body)),
        [body]
      );
    }
  );

  test(
    `${language}: a value from an earlier answer is percent-encoded in a query, and the parameter next to it stays as recorded`,
    { skip },
    async () => {
      const steps = [
        makeStep({
          method: "POST",
          url: `${API}/orders`,
          response: { ref: "ord_9f8e7d6c5b4a" },
        }),
        makeStep({
          url: `${API}/exports?order=ord_9f8e7d6c5b4a&format=csv%20v2`,
        }),
      ];

      await start(generate, command, steps, {
        replies: [{ ref: "ord/new+1&2" }],
      });

      assert.equal(
        itemAt(received, 1).path,
        "/exports?order=ord%2Fnew%2B1%262&format=csv%20v2"
      );
    }
  );

  test(
    `${language}: a value from an earlier answer is found in a list, and under a name with a dash in it`,
    { skip },
    async () => {
      const steps = [
        makeStep({
          method: "POST",
          url: `${API}/orders`,
          response: { items: [{ "order-ref": "ord_9f8e7d6c5b4a" }] },
        }),
        makeStep({ url: `${API}/orders/ord_9f8e7d6c5b4a` }),
      ];

      await start(generate, command, steps, {
        replies: [
          { items: [{ "order-ref": "ord_new1" }, { "order-ref": "ord_new2" }] },
        ],
      });

      assert.equal(itemAt(received, 1).path, "/orders/ord_new1");
    }
  );

  test(
    `${language}: a number that an answer gives as text is sent as a number where one was recorded`,
    { skip },
    async () => {
      const steps = [
        makeStep({
          method: "POST",
          url: `${API}/orders`,
          response: { number: "20261210" },
        }),
        makeStep({
          method: "POST",
          url: `${API}/invoices`,
          headers: [JSON_TYPE],
          body: { lines: [{ orderNumber: 20_261_210 }] },
        }),
      ];

      await start(generate, command, steps, {
        replies: [{ number: "20270101" }],
      });

      assert.deepEqual(parse(itemAt(received, 1).body), {
        lines: [{ orderNumber: 20_270_101 }],
      });
    }
  );

  test(
    `${language}: a header with a secret name is read from its variable, and another one is sent as recorded`,
    { skip },
    async () => {
      const steps = [
        makeStep({
          url: `${API}/exports`,
          headers: [
            { name: "X-Api-Key", value: "k-123" },
            { name: "X-Trace", value: "on" },
          ],
        }),
      ];

      const { script } = await start(generate, command, steps, {
        env: { BASE_URL: base, QADADDY_X_API_KEY: "live" },
      });

      assert.deepEqual(
        received.map(({ headers }) => [
          headers["x-api-key"],
          headers["x-trace"],
        ]),
        [["live", "on"]]
      );
      assert.ok(
        !script.includes("k-123"),
        "the recorded key is not in the script"
      );
    }
  );
}

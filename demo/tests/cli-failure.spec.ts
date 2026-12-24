// The file that `qadaddy run` writes for an AI tool when an API test fails, with the real Playwright on the demo site. A session is recorded on the
// site, and a proxy changes what the site answers: one run for each kind of failure. What the file says is in cli/test/failure-text.test.ts.
// Needs no browser. Run alone:
//   node --test tests/cli-failure.spec.ts

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import type { ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

import { ownCertificate } from "../../cli/test/certificate.ts";
import { get, recordOf, removeAfter } from "../../extension/test/helpers.ts";
import { recordSession } from "./clean-up-recording.ts";
import { changedSite } from "./proxy.ts";
import type { Call, Proxy } from "./proxy.ts";
import { ranOf } from "./reading.ts";
import { DEMO_USER, PASSWORD_ONLY, cleanEnv, run } from "./replay-shared.ts";
import { build, start } from "./site.ts";
import type { Site } from "./site.ts";

const CLI = fileURLToPath(
  new URL("../../dist/cli/qadaddy.js", import.meta.url)
);
const NODE_MODULES = fileURLToPath(new URL("../node_modules", import.meta.url));
const ONE_ROOM = /^\/api\/rooms\/[^/]+$/u;
const TIMES = /\(\d+(?:\.\d+)?m?s\)/gu;
// Long enough to be no word: the values of cookies and tokens, also in a JSON text.
const LONG_VALUE = /[\w.~+/=%-]{24,}/gu;

let dir: string;
let app: Site;
/** The session as it was recorded, and the same with a step that reads a room which is gone by now. */
let recording: string;
let oldRecording: string;

before(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "qadaddy-failure-e2e-"));
  if (!process.env.SKIP_BUILD) {
    build();
  }
  app = await start(path.join(dir, "app.db"), { AUTH_RATE_LIMIT: "off" });
  recording = await recordSession(app.base, DEMO_USER);
  oldRecording = await recordSession(app.base, DEMO_USER, { isBroken: true });
});
after(() => removeAfter(dir, () => app?.stop()));

interface Played {
  code: unknown;
  stdout: string;
  stderr: string;
  cwd: string;
  /** The files for an AI tool, by their names. */
  files: Record<string, string>;
}
interface PlayOptions {
  recordings?: Record<string, string>;
  args?: string[];
  env?: Record<string, string | undefined>;
}

/** Runs the recordings in a project of its own against the site at `base`. */
const play = async (
  base: string,
  {
    recordings = { "session.har.json": recording },
    args = [],
    env = {},
  }: PlayOptions = {}
): Promise<Played> => {
  const cwd = path.join(dir, randomUUID());
  mkdirSync(cwd);
  symlinkSync(NODE_MODULES, path.join(cwd, "node_modules"));
  writeFileSync(path.join(cwd, "package.json"), '{"private":true}');
  for (const [name, text] of Object.entries(recordings)) {
    writeFileSync(path.join(cwd, name), text);
  }
  const ran = await ranOf(
    run(process.execPath, [CLI, "run", ...Object.keys(recordings), ...args], {
      cwd,
      env: {
        ...cleanEnv,
        ...PASSWORD_ONLY,
        BASE_URL: base,
        CI: undefined,
        ...env,
      },
    })
  );
  const folder = path.join(cwd, ".qadaddy");
  // a run that stops before it starts writes nothing
  const names = existsSync(folder) ? readdirSync(folder) : [];
  const files = Object.fromEntries(
    names
      .filter((name) => name.endsWith(".failure.md"))
      .map((name) => [name, readFileSync(path.join(folder, name), "utf-8")])
  );
  return { ...ran, cwd, files };
};

/** The one file of a run that failed, and that the line on the terminal names. */
const fileOf = ({ code, stdout, stderr, files }: Played): string => {
  assert.equal(code, 1, stdout + stderr);
  assert.deepEqual(Object.keys(files), ["session.failure.md"], stderr);
  assert.match(stderr, /\.qadaddy\/session\.failure\.md holds what is known/u);
  return files["session.failure.md"] ?? "";
};

/** Fails when a long value of an answer of now can be read in the file, also an id, or the password of the demo user. */
const hasNoSecretOf = (text: string, { answers }: Proxy): void => {
  const secrets = answers
    .filter((answer) => /csrfToken|token|session_/iu.test(answer))
    .flatMap((answer) => answer.match(LONG_VALUE) ?? []);
  assert.ok(secrets.length >= 2, "nothing to look for");
  for (const secret of [...secrets, DEMO_USER.password]) {
    assert.ok(!text.includes(secret), `a secret is in the file:\n${text}`);
  }
};

const json = (status: number, body: unknown) => (response: ServerResponse) =>
  response
    .writeHead(status, { "Content-Type": "application/json" })
    .end(JSON.stringify(body));
const isLink = ({ method, url }: Call): boolean =>
  method === "POST" && url.endsWith("/assets") && url !== "/api/assets";
const isOneRoom = ({ method, url }: Call): boolean =>
  method === "GET" && ONE_ROOM.test(url);
/** Plays the recording against the site, with another answer to the calls for which `isIt` holds. */
const playWith = async (
  isIt: (call: Call) => boolean,
  answer: (response: ServerResponse, call: Call) => unknown,
  options: PlayOptions = {}
): Promise<string> => {
  const proxy = await changedSite(
    app,
    (_call, body) => body,
    (call, response) => {
      const isTaken = isIt(call);
      if (isTaken) {
        answer(response, call);
      }
      return isTaken;
    }
  );
  try {
    const text = fileOf(await play(proxy.base, options));
    hasNoSecretOf(text, proxy);
    return text;
  } finally {
    await proxy.stop();
  }
};

// Playwright prints with another reporter when CI is set, so both runs get the same CI: once without it, and once with it.
for (const [when, ci] of [
  ["without CI", undefined],
  ["with CI set", "1"],
] as const) {
  test(`a run that passes writes no file and prints the same as Playwright without the listener, ${when}`, async () => {
    const env = { CI: ci };
    const { code, stdout, stderr, files, cwd } = await play(app.base, { env });

    assert.equal(code, 0, stdout);
    assert.deepEqual([files, stderr], [{}, ""]);
    const alone = await ranOf(
      run(
        process.execPath,
        [
          path.join(NODE_MODULES, "@playwright/test/cli.js"),
          "test",
          "--config",
          ".qadaddy/playwright.config.mjs",
        ],
        {
          cwd,
          env: { ...cleanEnv, ...PASSWORD_ONLY, BASE_URL: app.base, ...env },
        }
      )
    );
    assert.equal(
      stdout.replaceAll(TIMES, ""),
      alone.stdout.replaceAll(TIMES, "")
    );
  });
}

test("another status: the step, both statuses and the fields of both answers", async () => {
  const text = await playWith(isLink, json(200, { data: { linked: true } }));

  assert.match(text, /5\. POST \/api\/rooms\//u);
  assert.match(text, /It got 200 OK\. The recording has 201 Created\./u);
  assert.match(text, /data\.linked: true or false/u);
  assert.match(text, /data\.assetIds: missing now/u);
});

test("a field that is gone and one of another type, with the recorded status", async () => {
  const proxy = await changedSite(app, (call, body) => {
    if (!isOneRoom(call)) {
      return body;
    }
    const { name, ...data } = recordOf(get(body, "data"), "the room");
    return { data: { ...data, assetIds: String(name) } };
  });
  try {
    const text = fileOf(await play(proxy.base));

    hasNoSecretOf(text, proxy);
    assert.match(text, /It got 200 OK, as recorded, but the answer has other/u);
    assert.match(text, /data\.name: missing now/u);
    assert.match(text, /data\.assetIds: string now, recorded as list/u);
  } finally {
    await proxy.stop();
  }
});

test("a record that is gone: the site answers 404, and the file says that the id stands fixed in the recording", async () => {
  const text = fileOf(
    await play(app.base, { recordings: { "session.har.json": oldRecording } })
  );

  assert.match(text, /It got 404 Not Found\. The recording has 200 OK\./u);
  assert.match(text, /uuid, fixed in the recording: no earlier answer has it/u);
});

test("no answer, an answer that ends in the middle, and one that does not come in time", async () => {
  const none = await playWith(isOneRoom, (response) =>
    response.socket?.destroy()
  );
  assert.match(none, /It got no answer\./u);
  assert.match(none, /The reason: socket hang up\./u);

  const half = await playWith(isOneRoom, (response) => {
    response.writeHead(200, { "Content-Length": 100 }).write('{"data":{"na');
    setTimeout(() => response.socket?.destroy(), 50);
  });
  assert.match(half, /the connection ended in the middle of the answer/u);

  const late = await playWith(isOneRoom, () => null, {
    args: ["--", "--timeout=3000"],
  });
  assert.match(late, /time limit of the test was over.*no answer yet/u);
  for (const text of [none, half, late]) {
    assert.match(text, /7\. GET \/api\/rooms\//u);
  }
});

test("a page, a picture and an empty answer are told by their type and size", async () => {
  const page = gzipSync("<html><body>marker-page</body></html>");
  const [html, picture, empty] = [
    await playWith(isOneRoom, (response) =>
      response
        .writeHead(502, {
          "Content-Type": "text/html",
          "Content-Encoding": "gzip",
        })
        .end(page)
    ),
    await playWith(isOneRoom, (response) =>
      response
        .writeHead(200, { "Content-Type": "image/png" })
        .end(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]))
    ),
    await playWith(isOneRoom, (response) => response.writeHead(500).end()),
  ];

  assert.match(
    html,
    /502 Bad Gateway\nContent-Type: text\/html\n[^]*left out.*less than 1 KB/u
  );
  assert.doesNotMatch(html, /marker-page/u);
  assert.match(
    picture,
    /Content-Type: image\/png\n[^]*left out.*less than 1 KB/u
  );
  assert.match(empty, /500 Internal Server Error[^]*It has no body\./u);
});

test("an answer that repeats the cookie, the token and the password shows none of them", async () => {
  const sent: string[] = [];
  const text = await playWith(isLink, (response, { headers }) => {
    const cookie = String(headers.cookie);
    const token = String(headers["x-csrf-token"]);
    sent.push(cookie.split("=").slice(1).join("="), token);
    json(403, {
      message: `Wrong: ${DEMO_USER.password}, ${cookie}`,
      echo: Buffer.from(`${DEMO_USER.password}:${token}`).toString("base64"),
      link: `/again?with=${encodeURIComponent(cookie)}`,
      key: token,
    })(response);
  });

  assert.equal(sent.length, 2);
  const inBase64 = Buffer.from(DEMO_USER.password).toString("base64");
  for (const secret of [...sent, inBase64.slice(0, 16)]) {
    assert.ok(secret.length >= 16);
    assert.ok(!text.includes(secret), text);
  }
  assert.match(text, /message: text, \d+ characters/u);
  assert.doesNotMatch(text, /Wrong/u);
});

test("a call of the clean-up that fails is named as such", async () => {
  const text = await playWith(
    ({ method, url }) => method === "DELETE" && url.startsWith("/api/assets/"),
    json(409, { error: "In use" })
  );

  assert.match(text, /a part of the clean-up after the test/u);
  assert.match(text, /DELETE \/api\/assets\//u);
  assert.match(text, /error: text, under 20 characters/u);
});

test("a variable that is not set and a certificate that is not trusted", async () => {
  // the recording was saved with its secrets taken out: the command names the variable before it starts the test
  const unset = await play(app.base, { env: { QADADDY_PASSWORD: undefined } });
  assert.deepEqual([unset.code, unset.stdout, unset.files], [2, "", {}]);
  assert.match(
    unset.stderr,
    /^qadaddy: Not set in the environment: QADADDY_PASSWORD\. The test needs a value for each\.\n$/u
  );
  assert.equal(existsSync(path.join(unset.cwd, ".qadaddy")), false);

  const server = await ownCertificate(dir);
  try {
    const text = fileOf(await play(server.base));
    assert.match(text, /the certificate of the server was refused/u);
  } finally {
    await server.stop();
  }
});

test("of two recordings, which two processes of Playwright run, the one that fails gets the file", async () => {
  const played = await play(app.base, {
    recordings: {
      "good.har.json": recording,
      "session.har.json": oldRecording,
    },
    args: ["--", "--workers=2"],
  });

  assert.match(fileOf(played), /404 Not Found/u);
  assert.match(played.stdout, /1 failed[^]*1 passed/u);
});

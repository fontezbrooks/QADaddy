// `qadaddy run --browser`, and what a failed run says about a certificate, with a stand-in for Playwright that says how it was started.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:https";
import path from "node:path";
import { test } from "node:test";

import { get, itemAt, parse, portOf } from "../../extension/test/helpers.ts";
import {
  makeProject,
  cli,
  write,
  saved,
  clicked,
  browserTextOf,
  SECOND,
} from "./tool.ts";

// ---------- run --browser ----------

const NO_BROWSER =
  "browserType.launch: Executable doesn't exist at /somewhere/chrome-headless-shell\\n║ Please run the following command ║";

test("run --browser writes one browser test per file and starts the Playwright of the project with them", async () => {
  const folder = makeProject();
  const files = [
    write(folder, "recordings/rooms.har.json", clicked()),
    write(folder, "recordings/more.har.json", clicked({}, { redact: false })),
  ];
  await cli(["run", itemAt(files, 0)], { cwd: folder });

  for (const args of [
    ["run", "--browser", ...files],
    ["run", ...files, "--browser"],
  ]) {
    const { code, stdout, stderr } = await cli(
      [...args, "--", "--retries", "2"],
      { cwd: folder, env: { QADADDY_PASSWORD: "x" } }
    );

    assert.deepEqual([code, stderr], [0, ""]);
    assert.deepEqual(get(parse(stdout), "args"), [
      "test",
      "--config",
      path.join(".qadaddy", "playwright.config.mjs"),
      "--retries",
      "2",
    ]);
    assert.deepEqual(readdirSync(path.join(folder, ".qadaddy")).sort(), [
      ".gitignore",
      "more.spec.ts",
      "playwright.config.mjs",
      "rooms.spec.ts",
    ]);
    const [first, ...rest] = readFileSync(
      path.join(folder, ".qadaddy/rooms.spec.ts"),
      "utf-8"
    ).split("\n");
    assert.equal(
      first,
      '// Made by "qadaddy run" from recordings/rooms.har.json, and made again on each run.'
    );
    assert.equal(
      rest.join("\n"),
      browserTextOf(
        clicked(),
        "npx qadaddy run --browser recordings/rooms.har.json -- --retries 2"
      )
    );
    assert.doesNotMatch(
      readFileSync(path.join(folder, ".qadaddy/more.spec.ts"), "utf-8"),
      /demo-password|session_token=/u
    );
    const { default: config } = await import(
      `${path.join(folder, ".qadaddy/playwright.config.mjs")}?${randomUUID()}`
    );
    assert.deepEqual([config.workers, config.use], [1, { trace: "off" }]);
  }
});

test("run --browser ends with the exit code of Playwright, and run without it needs no browser", async () => {
  const folder = makeProject();
  write(folder, "a.har.json", clicked());

  for (const code of [0, 1, 7]) {
    assert.equal(
      (
        await cli(["run", "--browser", "a.har.json"], {
          cwd: folder,
          env: { QADADDY_PASSWORD: "x", FAKE_EXIT: String(code) },
        })
      ).code,
      code
    );
  }
  rmSync(path.join(folder, "launched.txt"));
  assert.equal(
    (
      await cli(["run", "a.har.json"], {
        cwd: folder,
        env: { FAKE_LAUNCH: NO_BROWSER },
      })
    ).code,
    0
  );
  assert.equal(existsSync(path.join(folder, "launched.txt")), false);
});

test("run --browser without the browser of Playwright: one line with the command that installs it, code 2, and nothing is written", async () => {
  const folder = makeProject();
  write(folder, "a.har.json", clicked());
  for (const [args, env] of [
    [[], { FAKE_LAUNCH: NO_BROWSER }],
    [["--", "--headed"], { FAKE_HEADED: "/not/there" }],
  ] satisfies [string[], Record<string, string>][]) {
    const { code, stdout, stderr } = await cli(
      ["run", "--browser", "a.har.json", ...args],
      { cwd: folder, env: { QADADDY_PASSWORD: "x", ...env } }
    );

    assert.deepEqual([code, stdout], [2, ""]);
    assert.equal(
      stderr,
      "qadaddy: The browser of Playwright is not installed. Run: npx playwright install chromium\n"
    );
    assert.equal(existsSync(path.join(folder, ".qadaddy")), false);
  }
});

test("a browser that does not start for another reason, or another browser, is left to Playwright, which says what is wrong", async () => {
  const folder = makeProject();
  write(folder, "a.har.json", clicked());
  assert.equal(
    (
      await cli(["run", "--browser", "a.har.json"], {
        cwd: folder,
        env: {
          QADADDY_PASSWORD: "x",
          FAKE_LAUNCH: "Host system is missing dependencies",
        },
      })
    ).code,
    0
  );
  assert.equal(
    (
      await cli(["run", "--browser", "a.har.json", "--", "--browser=firefox"], {
        cwd: folder,
        env: { QADADDY_PASSWORD: "x", FAKE_LAUNCH: NO_BROWSER },
      })
    ).code,
    0
  );
});

test("run --browser names a value that is not set before it starts a browser, also an empty one: code 2, and nothing is written", async () => {
  const folder = makeProject();
  for (const name of ["a.har.json", "b.har.json"]) {
    write(folder, name, clicked());
  }
  for (const QADADDY_PASSWORD of [undefined, ""]) {
    const { code, stdout, stderr } = await cli(
      ["run", "--browser", "a.har.json", "b.har.json"],
      { cwd: folder, env: { QADADDY_PASSWORD, PASSWORD: "of-the-computer" } }
    );

    assert.deepEqual([code, stdout], [2, ""]);
    assert.equal(
      stderr,
      "qadaddy: Not set in the environment: QADADDY_PASSWORD. A recorded secret is never in a test.\n"
    );
    assert.equal(
      existsSync(path.join(folder, "launched.txt")) ||
        existsSync(path.join(folder, ".qadaddy")),
      false
    );
  }
});

// ---------- a certificate that Node does not trust ----------

/** A server with a certificate of its own, made for this run by openssl. Nobody trusts it unless told to. */
const ownCertificate = async (folder: string) => {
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
      "subjectAltName=DNS:localhost,IP:127.0.0.1",
      "-keyout",
      key,
      "-out",
      cert,
    ],
    { stdio: "ignore" }
  );
  const server = createServer(
    { key: readFileSync(key), cert: readFileSync(cert) },
    (_request, response) => response.end("{}")
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    base: `https://localhost:${portOf(server)}`,
    cert,
    stop: () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  };
};

test("a run that failed names an address whose certificate Node does not trust, and the setting that helps", async () => {
  const folder = makeProject();
  const site = await ownCertificate(folder);
  write(folder, "a.har.json", saved());
  const run = (args: string[], env?: Record<string, string>) =>
    cli(["run", ...args, "a.har.json"], {
      cwd: folder,
      env: {
        QADADDY_PASSWORD: "x",
        FAKE_EXIT: "1",
        BASE_URL: site.base,
        NODE_USE_SYSTEM_CA: "",
        NODE_EXTRA_CA_CERTS: "",
        NODE_OPTIONS: undefined,
        ...SECOND,
        ...env,
      },
    });
  try {
    for (const args of [[], ["--refusals"]]) {
      const { code, stderr } = await run(args);

      assert.equal(code, 1);
      assert.match(
        stderr,
        /qadaddy: Node does not trust the certificate of localhost:\d+, so no call got through to it\. .*(?:NODE_USE_SYSTEM_CA=1|NODE_OPTIONS=--use-system-ca).*NODE_EXTRA_CA_CERTS=<file>.*\.\n$/u
      );
      assert.doesNotMatch(stderr, /REJECT_UNAUTHORIZED|ignoreHTTPSErrors/u);
    }
    assert.match(
      (await run([], { NODE_USE_SYSTEM_CA: "1" })).stderr,
      /The computer does not trust it either\. Set NODE_EXTRA_CA_CERTS=<file>/u
    );

    const trusted = await run([], { NODE_EXTRA_CA_CERTS: site.cert });
    const passed = await run([], { FAKE_EXIT: "0" });
    const inBrowser = await cli(
      ["run", "--browser", write(folder, "b.har.json", clicked())],
      {
        cwd: folder,
        env: { QADADDY_PASSWORD: "x", FAKE_EXIT: "1", BASE_URL: site.base },
      }
    );
    for (const { stderr } of [trusted, passed, inBrowser]) {
      assert.equal(stderr, "");
    }
  } finally {
    await site.stop();
  }
});

test("a run that failed for another reason says nothing about certificates: no answer, no such host, a page without one, an address that is none", async () => {
  const folder = makeProject();
  write(folder, "a.har.json", saved());
  for (const BASE_URL of [
    "https://127.0.0.1:1",
    "https://no-such-host.invalid",
    "http://127.0.0.1:1",
    "not-an-address",
  ]) {
    const { code, stderr } = await cli(["run", "a.har.json"], {
      cwd: folder,
      env: { QADADDY_PASSWORD: "x", FAKE_EXIT: "1", BASE_URL },
    });

    assert.deepEqual([code, stderr], [1, ""], BASE_URL);
  }
});

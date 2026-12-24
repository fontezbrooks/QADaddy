// `qadaddy sign-in <file>` opens the browser of Playwright with a window at the first page of the recording. The person signs in, in any
// way, and closes the window; then the session is saved in .qadaddy/session.json, in the storageState format of Playwright, and git ignores
// it. The stand-in for Playwright in tool.ts closes the page at once, as the person would. All values are made up.

import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { harEntry } from "../../extension/test/helpers.ts";
import { call, harOf } from "./failing.ts";
import { clicked, cli, makeProject, write } from "./tool.ts";

const FILE = "rooms.har.json";
const STATE = {
  cookies: [
    {
      name: "sid",
      value: "made-up-signed-in-4",
      domain: "localhost",
      path: "/",
      expires: -1,
      httpOnly: true,
      secure: false,
      sameSite: "Lax",
    },
  ],
  origins: [
    {
      origin: "http://localhost:3000",
      localStorage: [{ name: "theme", value: "dark" }],
    },
  ],
};
const SAVED =
  "qadaddy: Saved the session in .qadaddy/session.json. It can act as you, so keep it to yourself: git ignores it. qadaddy run sends it where a recording has no sign-in that it can replay.";
const QUIT =
  "qadaddy: The browser was quit before its window was closed, so nothing was saved. Close the window, not the browser.";
const SIGNS_IN = `qadaddy: ${FILE}: The script of this recording sends no recorded cookie, so qadaddy run does not send the saved session for it.`;
/** A recording made after the sign-in, with no clicks. */
const AFTER = harOf(
  [
    call(1, "GET", "/api/rooms", {
      headers: { Cookie: "sid=made-up-recorded-1" },
      response: { rooms: [] },
    }),
  ],
  {},
  { redact: false }
);

const read = (folder: string, name: string): string =>
  readFileSync(path.join(folder, name), "utf-8");

/** Signs in with the recording in a new project, or in `folder`. */
const signIn = async (
  recording: string,
  {
    env = {},
    folder = makeProject(),
  }: { env?: Record<string, string>; folder?: string } = {}
) => {
  const ran = await cli(["sign-in", write(folder, FILE, recording)], {
    cwd: folder,
    env: { FAKE_STATE: JSON.stringify(STATE), ...env },
  });
  const opened = path.join(folder, "opened.txt");
  return {
    ...ran,
    folder,
    opened: existsSync(opened) ? read(folder, "opened.txt") : null,
  };
};

test("sign-in opens a window at the first page and saves the session as Playwright's storageState when it is closed", async () => {
  const ran = await signIn(clicked());

  assert.equal(ran.code, 0, ran.stderr);
  assert.equal(ran.stdout, "");
  assert.deepEqual(JSON.parse(read(ran.folder, "launched.txt")), {
    headless: false,
  });
  assert.equal(ran.opened, "http://localhost:3000/sign-in");
  assert.deepEqual(
    JSON.parse(read(ran.folder, ".qadaddy/session.json")),
    STATE
  );
  assert.ok(existsSync(path.join(ran.folder, "closed.txt")));
  const lines = ran.stderr.trimEnd().split("\n");
  assert.equal(
    lines[0],
    "qadaddy: Sign in at http://localhost:3000/sign-in in the window that opens, in any way the site offers. Then close the window: the session is saved when it closes."
  );
  assert.equal(lines.at(-1), SAVED);
  assert.ok(!ran.stderr.includes("made-up-signed-in-4"));
});

test("only the owner may read the saved session", async () => {
  const ran = await signIn(AFTER);

  // the last three octal digits are the permissions of owner, group and others
  assert.equal(
    statSync(path.join(ran.folder, ".qadaddy/session.json"))
      .mode.toString(8)
      .slice(-3),
    "600"
  );
});

test("sign-in adds .qadaddy/ to .gitignore once, also when it runs again, and the folder ignores itself", async () => {
  const first = await signIn(AFTER);
  const again = await signIn(AFTER, { folder: first.folder });

  assert.equal(again.code, 0, again.stderr);
  assert.equal(read(first.folder, ".gitignore"), ".qadaddy/\n");
  assert.equal(read(first.folder, ".qadaddy/.gitignore"), "*\n");
});

test("sign-in adds the line on a line of its own to a .gitignore that has no line end at its end", async () => {
  const folder = makeProject();
  write(folder, ".gitignore", "node_modules");
  await signIn(AFTER, { folder });

  assert.equal(read(folder, ".gitignore"), "node_modules\n.qadaddy/\n");
});

for (const line of [".qadaddy", "/.qadaddy/", "  .qadaddy/  "]) {
  test(`sign-in leaves a .gitignore that already has ${JSON.stringify(line)} as it is`, async () => {
    const folder = makeProject();
    write(folder, ".gitignore", `dist\r\n${line}\r\n`);
    await signIn(AFTER, { folder });

    assert.equal(read(folder, ".gitignore"), `dist\r\n${line}\r\n`);
  });
}

test("a recording with no clicks opens its first address, and BASE_URL moves it", async () => {
  const recorded = await signIn(AFTER);
  const moved = await signIn(AFTER, {
    env: { BASE_URL: "http://127.0.0.1:4000" },
  });

  assert.equal(recorded.opened, "http://localhost:3000/");
  assert.equal(moved.opened, "http://127.0.0.1:4000/");
  assert.doesNotMatch(recorded.stderr, /sends no recorded cookie/u);
});

test("BASE_URL moves the first page of the clicks too, with its path", async () => {
  const ran = await signIn(clicked(), {
    env: { BASE_URL: "http://127.0.0.1:4000/" },
  });

  assert.equal(ran.opened, "http://127.0.0.1:4000/sign-in");
});

test("a recording that signs in by itself is told that run will not send the session for it, and it is saved all the same", async () => {
  const ran = await signIn(clicked());

  assert.ok(ran.stderr.split("\n").includes(SIGNS_IN), ran.stderr);
  assert.ok(existsSync(path.join(ran.folder, ".qadaddy/session.json")));
});

test("a browser that is quit before its window is closed saves nothing and ends with 2", async () => {
  const ran = await signIn(AFTER, { env: { FAKE_QUIT: "1" } });

  assert.equal(ran.code, 2);
  assert.ok(ran.stderr.split("\n").includes(QUIT), ran.stderr);
  assert.equal(
    existsSync(path.join(ran.folder, ".qadaddy/session.json")),
    false
  );
});

test("a page that cannot be opened saves nothing, closes the browser and ends with 2", async () => {
  const ran = await signIn(AFTER, {
    env: { FAKE_GOTO: "page.goto: net::ERR_CONNECTION_REFUSED\nmore" },
  });

  assert.equal(ran.code, 2);
  assert.equal(
    ran.stderr.trimEnd().split("\n").at(-1),
    "qadaddy: http://localhost:3000/ could not be opened: page.goto: net::ERR_CONNECTION_REFUSED"
  );
  assert.ok(existsSync(path.join(ran.folder, "closed.txt")));
  assert.equal(
    existsSync(path.join(ran.folder, ".qadaddy/session.json")),
    false
  );
});

for (const args of [["sign-in"], ["sign-in", "a.har.json", "b.har.json"]]) {
  test(`sign-in with ${args.length - 1} files shows how it is used and ends with 2`, async () => {
    const folder = makeProject();
    const { code, stderr } = await cli(args, { cwd: folder });

    assert.equal(code, 2);
    assert.match(stderr, /^Usage: .*qadaddy sign-in <file>/u);
    assert.equal(existsSync(path.join(folder, "launched.txt")), false);
  });
}

test("sign-in of a file that is not there says so and starts nothing", async () => {
  const folder = makeProject();
  const { code, stderr } = await cli(["sign-in", "gone.har.json"], {
    cwd: folder,
  });

  assert.deepEqual(
    [code, stderr],
    [2, "qadaddy: gone.har.json: There is no such file.\n"]
  );
  assert.equal(existsSync(path.join(folder, ".gitignore")), false);
});

test("sign-in without Playwright, or without its browser, says what to install and writes nothing", async () => {
  const bare = makeProject({ hasPlaywright: false });
  const noPlaywright = await cli(["sign-in", write(bare, FILE, AFTER)], {
    cwd: bare,
  });
  const noBrowser = await signIn(AFTER, {
    env: { FAKE_HEADED: "/nowhere/chrome" },
  });

  assert.deepEqual(
    [noPlaywright.code, noPlaywright.stderr],
    [
      2,
      "qadaddy: @playwright/test is not installed here. Run: npm install -D @playwright/test\n",
    ]
  );
  assert.deepEqual(
    [noBrowser.code, noBrowser.stderr],
    [
      2,
      "qadaddy: The browser of Playwright is not installed. Run: npx playwright install chromium\n",
    ]
  );
  for (const folder of [bare, noBrowser.folder]) {
    assert.equal(existsSync(path.join(folder, ".gitignore")), false);
  }
});

test("help names the command", async () => {
  const { code, stdout } = await cli(["--help"]);

  assert.equal(code, 0);
  assert.match(stdout, /^ {2}sign-in {11}opens a browser/mu);
});

test("sign-in of a recording with no page and no call says so and starts nothing", async () => {
  const folder = makeProject();
  const { code, stderr } = await cli(
    ["sign-in", write(folder, FILE, harOf([]))],
    {
      cwd: folder,
    }
  );

  assert.equal(code, 2);
  assert.equal(
    stderr,
    `qadaddy: ${FILE}: There is no page in this file to sign in at.\n`
  );
  assert.equal(existsSync(path.join(folder, "launched.txt")), false);
});

// ---------- what it shows of the page, and where the page is ----------

const AT = "2026-12-14T18:00:00.000Z";
/** A recording whose clicks begin on this page, made after the sign-in, with its calls to `api`. */
const opensAt = (page: string, api = "http://localhost:3000"): string =>
  harOf(
    [
      harEntry({
        url: `${api}/api/rooms`,
        headers: {
          Cookie: "sid=made-up-recorded-1",
          Origin: new URL(page).origin,
        },
        response: { rooms: [] },
        second: 1,
      }),
    ],
    { actions: [{ at: AT, page, kind: "open" }] },
    { redact: false }
  );

test("sign-in opens the whole first page, and shows it without its query or fragment, which can hold a secret", async () => {
  const page =
    "http://localhost:3000/sign-in?a=`\"b'&token=made-up-secret-7#code=made-up-secret-8";
  const ran = await signIn(opensAt(page), {
    env: { FAKE_GOTO: `page.goto: net::ERR_ABORTED at ${page}` },
  });

  assert.equal(ran.opened, new URL(page).href);
  assert.ok(!ran.stderr.includes("made-up-secret"), ran.stderr);
  assert.equal(
    ran.stderr.trimEnd().split("\n").at(-1),
    "qadaddy: http://localhost:3000/sign-in could not be opened: page.goto: net::ERR_ABORTED at http://localhost:3000/sign-in"
  );
});

test("a page whose site gets no call, only named in the Origin header, is moved by its own BASE_URL", async () => {
  const ran = await signIn(opensAt("http://app.example.test/rooms"), {
    env: {
      BASE_URL: "http://127.0.0.1:4000",
      BASE_URL_2: "http://127.0.0.1:4100",
    },
  });

  assert.equal(ran.code, 0, ran.stderr);
  assert.equal(ran.opened, "http://127.0.0.1:4100/rooms");
});

test("a page that BASE_URL moves keeps its fragment, the route of a site that routes by it", async () => {
  const ran = await signIn(opensAt("http://app.example.test/#/login"), {
    env: {
      BASE_URL: "http://127.0.0.1:4000",
      BASE_URL_2: "http://127.0.0.1:4100",
    },
  });

  assert.equal(ran.opened, "http://127.0.0.1:4100/#/login");
});

test("sign-in shows the first page without the user name and password that its address holds", async () => {
  const page = "http://made-up-user:made-up-secret-9@localhost:3000/sign-in";
  const ran = await signIn(opensAt(page), {
    env: { FAKE_GOTO: `page.goto: net::ERR_ABORTED at ${page}` },
  });

  assert.equal(ran.opened, page);
  assert.ok(!ran.stderr.includes("made-up-"), ran.stderr);
  assert.equal(
    ran.stderr.trimEnd().split("\n").at(-1),
    "qadaddy: http://localhost:3000/sign-in could not be opened: page.goto: net::ERR_ABORTED at http://localhost:3000/sign-in"
  );
});

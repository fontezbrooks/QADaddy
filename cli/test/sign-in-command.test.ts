// `qadaddy sign-in <file>` opens the browser of Playwright with a window at the first page of the recording. The person signs in, in any
// way, and closes the window; then the session is saved in .qadaddy/session.json, in the storageState format of Playwright, and git ignores
// it. The stand-in for Playwright in tool.ts closes the page at once, as the person would. All values are made up.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  statSync,
  symlinkSync,
} from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { toHar } from "../../extension/lib/recording.ts";
import {
  call as browserCall,
  click,
  open,
  recordingOf,
} from "../../extension/test/browser-recordings.ts";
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

/** Keeps the Git settings of the person who runs the tests, and any repository around the folder, out of a test. */
const ownGit = (folder: string): Record<string, string | undefined> => ({
  GIT_CONFIG_GLOBAL: path.join(folder, "no-gitconfig"),
  GIT_CONFIG_NOSYSTEM: "1",
  XDG_CONFIG_HOME: path.join(folder, "no-config"),
  GIT_CEILING_DIRECTORIES: path.dirname(folder),
  GIT_DIR: undefined,
  GIT_WORK_TREE: undefined,
  GIT_INDEX_FILE: undefined,
});
const git = (folder: string, args: string[]): void => {
  execFileSync("git", args, {
    cwd: folder,
    env: { ...process.env, ...ownGit(folder) },
    stdio: "ignore",
  });
};
/** A new project that is a Git repository of its own. */
const gitProject = (): string => {
  const folder = makeProject();
  git(folder, ["init", "--quiet"]);
  return folder;
};
/** Whether Git, asked itself, ignores the saved session. */
const isIgnored = (folder: string): boolean =>
  spawnSync("git", ["check-ignore", "--quiet", "--", ".qadaddy/session.json"], {
    cwd: folder,
    env: { ...process.env, ...ownGit(folder) },
  }).status === 0;

/** Signs in with the recording in a new project, or in `folder`. */
const signIn = async (
  recording: string,
  {
    env = {},
    folder = makeProject(),
  }: { env?: Record<string, string | undefined>; folder?: string } = {}
) => {
  const ran = await cli(["sign-in", write(folder, FILE, recording)], {
    cwd: folder,
    env: { ...ownGit(folder), FAKE_STATE: JSON.stringify(STATE), ...env },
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

test("outside a Git repository, sign-in adds .qadaddy/ to .gitignore once, also when it runs again, and the folder ignores itself", async () => {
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

test("when git cannot be found, sign-in adds its line, as nothing says the folder is ignored", async () => {
  const folder = gitProject();
  write(folder, ".gitignore", "/.qadaddy\n");
  const ran = await signIn(AFTER, { folder, env: { PATH: "" } });

  assert.equal(ran.code, 0, ran.stderr);
  assert.equal(read(folder, ".gitignore"), "/.qadaddy\n.qadaddy/\n");
});

// In a repository, Git itself says whether the session is ignored.
for (const [name, text] of [
  ["a later !.qadaddy/ that brings the folder back", ".qadaddy/\n!.qadaddy/\n"],
  ["only .qadaddy/ with a tab at its end, which Git keeps", ".qadaddy/\t\n"],
  ["only .qadaddy/ with spaces in front, which Git keeps", "  .qadaddy/\n"],
] as const) {
  test(`in a Git repository, sign-in adds its line to a .gitignore with ${name}, and Git then ignores the session`, async () => {
    const folder = gitProject();
    write(folder, ".gitignore", text);
    // a .gitignore of the folder that keeps only other files out, as Codex found
    write(folder, ".qadaddy/.gitignore", "*.spec.ts\n");
    const ran = await signIn(AFTER, { folder });

    assert.equal(ran.code, 0, ran.stderr);
    assert.equal(read(folder, ".gitignore"), `${text}.qadaddy/\n`);
    assert.ok(isIgnored(folder));
  });
}

// Git drops spaces at the end of a pattern, so these lines keep the folder out.
for (const line of [
  ".qadaddy/",
  ".qadaddy",
  "/.qadaddy/",
  ".qadaddy/   ",
  "*.json",
]) {
  test(`in a Git repository, sign-in leaves a .gitignore that already has ${JSON.stringify(line)} as it is`, async () => {
    const folder = gitProject();
    write(folder, ".gitignore", `dist\n${line}\n`);
    await signIn(AFTER, { folder });

    assert.equal(read(folder, ".gitignore"), `dist\n${line}\n`);
  });
}

test("in a Git repository, sign-in writes no .gitignore when .git/info/exclude already keeps the folder out", async () => {
  const folder = gitProject();
  write(folder, ".git/info/exclude", ".qadaddy/\n");
  const ran = await signIn(AFTER, { folder });

  assert.equal(ran.code, 0, ran.stderr);
  assert.equal(existsSync(path.join(folder, ".gitignore")), false);
  assert.ok(isIgnored(folder));
});

test("in a Git repository, sign-in adds its line once, also when the saved session was added to git by force", async () => {
  const folder = gitProject();
  await signIn(AFTER, { folder });
  git(folder, ["add", "--force", ".qadaddy/session.json"]);
  const again = await signIn(AFTER, { folder });

  assert.equal(again.code, 0, again.stderr);
  assert.equal(read(folder, ".gitignore"), ".qadaddy/\n");
});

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

test("a clicks recording signed in by a token only is not told that run will not send the session: its clicks test loads it", async () => {
  const tokenOnly = toHar(
    recordingOf(
      [
        browserCall(1.1, "GET", "/api/rooms", {
          headers: { Authorization: "Bearer made-up-token-1" },
          response: { data: [] },
        }),
      ],
      [open(1), click(5, "Menu")]
    ),
    { version: "0.1.0", redact: false }
  ).text;

  const ran = await signIn(tokenOnly);

  assert.equal(ran.code, 0, ran.stderr);
  assert.doesNotMatch(ran.stderr, /does not send the saved session/u);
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

// A test system can be mounted under a path. The scripts send to BASE_URL followed by the recorded path, so sign-in opens the same place.
const MOUNTED = opensAt(
  "https://recorded.example/sign-in?x=1",
  "https://recorded.example"
);
for (const [base, page] of [
  ["https://staging.example/app", "https://staging.example/app/sign-in?x=1"],
  ["https://staging.example/app/", "https://staging.example/app/sign-in?x=1"],
  ["https://staging.example", "https://staging.example/sign-in?x=1"],
  ["https://staging.example/", "https://staging.example/sign-in?x=1"],
] as const) {
  test(`BASE_URL=${base} opens ${page}`, async () => {
    const ran = await signIn(MOUNTED, { env: { BASE_URL: base } });

    assert.equal(ran.code, 0, ran.stderr);
    assert.equal(ran.opened, page);
  });
}

test("sign-in and the script both put the recorded path after the whole BASE_URL", async () => {
  const ran = await signIn(MOUNTED, {
    env: { BASE_URL: "https://staging.example/app" },
  });
  const script = await cli(["generate", path.join(ran.folder, FILE)], {
    cwd: ran.folder,
  });

  assert.equal(ran.opened, "https://staging.example/app/sign-in?x=1");
  assert.match(script.stdout, /`\$\{BASE_URL\}\/api\/rooms`/u);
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

// ---------- what is in the place of the session ----------

const KEEP = "made-up notes of the person\n";
/** Says that sign-in stopped before the browser opened, and before it wrote anything. */
const assertRefused = (
  ran: { code: unknown; stderr: string; folder: string },
  line: string
): void => {
  assert.deepEqual([ran.code, ran.stderr], [2, `qadaddy: ${line}\n`]);
  assert.equal(existsSync(path.join(ran.folder, "launched.txt")), false);
  assert.equal(existsSync(path.join(ran.folder, ".gitignore")), false);
};

test("sign-in refuses a link in the place of the session before the browser opens, and leaves the file it leads to as it was", async () => {
  const folder = makeProject();
  const elsewhere = path.join(makeProject(), "notes.txt");
  write(path.dirname(elsewhere), "notes.txt", KEEP);
  mkdirSync(path.join(folder, ".qadaddy"));
  symlinkSync(elsewhere, path.join(folder, ".qadaddy/session.json"));
  const ran = await signIn(AFTER, { folder });

  assertRefused(
    ran,
    ".qadaddy/session.json is a link, not a file that qadaddy made. Remove it first."
  );
  assert.equal(readFileSync(elsewhere, "utf-8"), KEEP);
  assert.ok(
    lstatSync(path.join(folder, ".qadaddy/session.json")).isSymbolicLink()
  );
});

test("sign-in refuses a link to no file in the place of the session, and makes no file where it leads", async () => {
  const folder = makeProject();
  const nowhere = path.join(makeProject(), "made-by-the-link.json");
  mkdirSync(path.join(folder, ".qadaddy"));
  symlinkSync(nowhere, path.join(folder, ".qadaddy/session.json"));
  const ran = await signIn(AFTER, { folder });

  assertRefused(
    ran,
    ".qadaddy/session.json is a link, not a file that qadaddy made. Remove it first."
  );
  assert.equal(existsSync(nowhere), false);
});

test("sign-in refuses a folder in the place of the session", async () => {
  const folder = makeProject();
  mkdirSync(path.join(folder, ".qadaddy/session.json"), { recursive: true });
  const ran = await signIn(AFTER, { folder });

  assertRefused(
    ran,
    ".qadaddy/session.json is something else, not a file that qadaddy made. Remove it first."
  );
});

for (const text of [KEEP, "null", "[]", '{"cookies":[]}', '{"origins":[]}']) {
  test(`sign-in refuses a file that is no saved session, ${JSON.stringify(text)}, and leaves it as it was`, async () => {
    const folder = makeProject();
    write(folder, ".qadaddy/session.json", text);
    const ran = await signIn(AFTER, { folder });

    assertRefused(
      ran,
      ".qadaddy/session.json is not a session that qadaddy sign-in saved, so it is not written over. Remove it first."
    );
    assert.equal(read(folder, ".qadaddy/session.json"), text);
  });
}

test("sign-in replaces a session that it saved before", async () => {
  const folder = makeProject();
  const old = {
    cookies: [{ ...STATE.cookies[0], value: "made-up-old-2" }],
    origins: [],
  };
  write(folder, ".qadaddy/session.json", JSON.stringify(old));
  const ran = await signIn(AFTER, { folder });

  assert.equal(ran.code, 0, ran.stderr);
  assert.deepEqual(JSON.parse(read(folder, ".qadaddy/session.json")), STATE);
});

test("sign-in refuses a link in the place of its folder, and writes nothing where it leads", async () => {
  const folder = makeProject();
  const elsewhere = makeProject();
  symlinkSync(elsewhere, path.join(folder, ".qadaddy"));
  const ran = await signIn(AFTER, { folder });

  assertRefused(
    ran,
    ".qadaddy is a link, not a folder that qadaddy made. Remove it first."
  );
  assert.equal(existsSync(path.join(elsewhere, "session.json")), false);
  assert.equal(existsSync(path.join(elsewhere, ".gitignore")), false);
});

test("sign-in refuses a file in the place of its folder", async () => {
  const folder = makeProject();
  write(folder, ".qadaddy", KEEP);
  const ran = await signIn(AFTER, { folder });

  assertRefused(
    ran,
    ".qadaddy is something else, not a folder that qadaddy made. Remove it first."
  );
  assert.equal(read(folder, ".qadaddy"), KEEP);
});

test("sign-in refuses a link in the place of the .gitignore of its folder, and makes no file where it leads", async () => {
  const folder = makeProject();
  const nowhere = path.join(makeProject(), "made-by-the-link");
  mkdirSync(path.join(folder, ".qadaddy"));
  symlinkSync(nowhere, path.join(folder, ".qadaddy/.gitignore"));
  const ran = await signIn(AFTER, { folder });

  assertRefused(
    ran,
    ".qadaddy/.gitignore is a link, not a file that qadaddy made. Remove it first."
  );
  assert.equal(existsSync(nowhere), false);
});

test("sign-in leaves a .gitignore of its folder that the person wrote as it is", async () => {
  const folder = makeProject();
  write(folder, ".qadaddy/.gitignore", "*.json\n");
  const ran = await signIn(AFTER, { folder });

  assert.equal(ran.code, 0, ran.stderr);
  assert.equal(read(folder, ".qadaddy/.gitignore"), "*.json\n");
});

test("sign-in refuses a .gitignore of the project that is a link before the browser opens, and leaves the file it leads to as it was", async () => {
  const folder = makeProject();
  const elsewhere = path.join(makeProject(), "ignored.txt");
  write(path.dirname(elsewhere), "ignored.txt", KEEP);
  symlinkSync(elsewhere, path.join(folder, ".gitignore"));
  const ran = await signIn(AFTER, { folder });

  assert.deepEqual(
    [ran.code, ran.stderr],
    [
      2,
      "qadaddy: .gitignore is a link, and qadaddy writes through none. Add the line .qadaddy/ to it yourself, then sign in again.\n",
    ]
  );
  assert.equal(existsSync(path.join(folder, "launched.txt")), false);
  assert.equal(readFileSync(elsewhere, "utf-8"), KEEP);
});

test("sign-in checks the place of the session again when the window closes, and writes through no link that came while it was open", async () => {
  const elsewhere = path.join(makeProject(), "notes.txt");
  write(path.dirname(elsewhere), "notes.txt", KEEP);
  const ran = await signIn(AFTER, { env: { FAKE_LINK: elsewhere } });

  assert.equal(ran.code, 2);
  assert.equal(
    ran.stderr.trimEnd().split("\n").at(-1),
    "qadaddy: .qadaddy/session.json is a link, not a file that qadaddy made. Remove it first."
  );
  assert.ok(existsSync(path.join(ran.folder, "closed.txt")));
  assert.equal(readFileSync(elsewhere, "utf-8"), KEEP);
});

// When an API test fails, `qadaddy run` writes a file for an AI tool. Here: when it is written, where, and what a run does besides. The text of the
// file is tested in failure-text.test.ts and failure-secrets.test.ts, and the real Playwright in demo/tests/cli-failure.spec.ts.

import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { CHAIN as ROOMS } from "../../extension/test/clean-up-shared.ts";
import { harEntry } from "../../extension/test/helpers.ts";
import { makeBox, putInBox } from "../sealed.ts";
import { ownCertificate } from "./certificate.ts";
import {
  CHAIN,
  LIVE_TOKEN,
  address,
  answerWith,
  asRecorded,
  call,
  fileOf,
  filesIn,
  harOf,
  playerProject,
  SIGNS_IN,
  runAgainst,
  section,
  thirdIs,
} from "./failing.ts";
import { SECOND, cli, write } from "./tool.ts";

const FILE = "rooms.failure.md";
const GONE = thirdIs({ status: 404, body: { error: "Room not found" } });

// ---------- when it is written ----------

test("a recording whose test fails gets one file next to its test, and one line says where it is", async () => {
  const { code, stderr, files, left } = await runAgainst(GONE);

  assert.equal(code, 1);
  assert.deepEqual(Object.keys(files), [FILE]);
  assert.match(files[FILE] ?? "", /404 Not Found/u);
  assert.equal(
    stderr,
    `${SIGNS_IN}qadaddy: rooms.har.json failed. For the AI tool that you use, ${path.join(".qadaddy", FILE)} holds what is known about it. It shows no values, only names of fields, parts of addresses and kinds. Read it before you pass it on.\n`
  );
  assert.deepEqual(left, []);
});

test("a run that passes writes no file, says only which step signs in and leaves nothing behind", async () => {
  const { code, stdout, stderr, files, left } = await runAgainst(asRecorded());

  assert.equal(code, 0, stdout);
  assert.deepEqual([stdout, stderr], ["passed rooms.spec.ts\n", SIGNS_IN]);
  assert.deepEqual([files, left], [{}, []]);
});

test("of two recordings only the one that fails gets a file", async () => {
  const { code, files } = await runAgainst(
    asRecorded(({ path: url }) =>
      url === "/api/other" ? { status: 500 } : undefined
    ),
    {
      recordings: {
        "good.har.json": harOf(CHAIN),
        "bad.har.json": harOf([call(1, "GET", "/api/other")]),
        "also good.har.json": harOf(CHAIN),
      },
    }
  );

  assert.equal(code, 1);
  assert.deepEqual(Object.keys(files), ["bad.failure.md"]);
});

test("each of two recordings that fail gets its own file and its own line", async () => {
  const { stderr, files } = await runAgainst(GONE, {
    recordings: {
      "rooms.har.json": harOf(CHAIN),
      "users.har.json": harOf(CHAIN),
    },
  });

  assert.deepEqual(Object.keys(files), [
    "rooms.failure.md",
    "users.failure.md",
  ]);
  assert.match(
    files["rooms.failure.md"] ?? "",
    /qadaddy run rooms\.har\.json/u
  );
  assert.match(
    files["users.failure.md"] ?? "",
    /qadaddy run users\.har\.json/u
  );
  assert.equal(stderr.match(/Read it before you pass it on/gu)?.length, 2);
});

test("the file of an earlier run is gone after the next one, whatever that one runs", async () => {
  for (const args of [[], ["--twice"], ["--browser"], ["--refusals"]]) {
    const folder = playerProject();
    await runAgainst(GONE, { folder });
    assert.ok(existsSync(path.join(folder, ".qadaddy", FILE)));
    const theirs = write(folder, ".qadaddy/mine.failure.md", "# My own notes");

    write(folder, "other.har.json", harOf([call(1, "GET", "/api/rooms/1")]));
    await cli(["run", ...args, "other.har.json"], { cwd: folder, env: SECOND });

    const files = filesIn(folder);
    // --browser and --refusals stop before they write anything when the recording has nothing for them
    if (args.length === 0 || args[0] === "--twice") {
      assert.equal(files[FILE], undefined, args.join(" "));
    }
    assert.equal(
      readFileSync(path.join(folder, theirs), "utf-8"),
      "# My own notes"
    );
  }
});

test("--twice and --refusals write no such file, and their config does not listen", async () => {
  for (const option of ["--twice", "--refusals"]) {
    const { code, files, folder, stdout, left } = await runAgainst(
      () => ({ status: 500 }),
      { args: [option], env: SECOND }
    );

    assert.equal(code, 1, stdout);
    assert.deepEqual([files, left], [{}, []], option);
    const config = path.join(folder, ".qadaddy/playwright.config.mjs");
    assert.doesNotMatch(readFileSync(config, "utf-8"), /watch/u);
  }
});

test("a test that passes when it is tried again leaves no file, and one that never passes tells of its first try", async () => {
  let tries = 0;
  const flaky = asRecorded(({ path: url }) => {
    tries += url === "/api/sign-in" ? 1 : 0;
    return url.startsWith("/api/rooms/") && tries === 1
      ? { status: 500 }
      : undefined;
  });
  const passed = await runAgainst(flaky, { args: ["--", "--retries=2"] });
  assert.equal(passed.code, 0, passed.stdout);
  assert.deepEqual([passed.files, passed.stderr], [{}, SIGNS_IN]);

  tries = 0;
  const never = asRecorded(({ path: url }) => {
    tries += url === "/api/sign-in" ? 1 : 0;
    return url.startsWith("/api/rooms/") ? { status: 500 + tries } : undefined;
  });
  const text = fileOf(await runAgainst(never, { args: ["--", "--retries=2"] }));
  assert.match(section(text, 3), /HTTP 501/u);
});

test("a recording that passes when it is tried again has no file either when another one fails for good", async () => {
  let tries = 0;
  const { code, files } = await runAgainst(
    asRecorded(({ path: url }) => {
      if (url === "/api/other") {
        return { status: 500 };
      }
      tries += url === "/api/sign-in" ? 1 : 0;
      return url.startsWith("/api/rooms/") && tries === 1
        ? { status: 500 }
        : undefined;
    }),
    {
      recordings: {
        "flaky.har.json": harOf(CHAIN),
        "bad.har.json": harOf([call(1, "GET", "/api/other")]),
      },
      args: ["--", "--retries=1"],
    }
  );

  assert.equal(code, 1);
  assert.deepEqual(Object.keys(files), ["bad.failure.md"]);
});

test("with --repeat-each the file tells of a repetition that failed, not of one that passed", async () => {
  let rooms = 0;
  const second = asRecorded(({ path: url }) => {
    rooms += url.startsWith("/api/rooms/") ? 1 : 0;
    return rooms === 2 && url.startsWith("/api/rooms/")
      ? { status: 503 }
      : undefined;
  });

  const ran = await runAgainst(second, { args: ["--", "--repeat-each=3"] });

  assert.match(section(fileOf(ran), 3), /HTTP 503/u);
});

// ---------- each kind of failure ----------

const makes = (at: number, id: string) =>
  call(at, "POST", "/api/rooms", {
    body: { name: `Room ${at}` },
    status: 201,
    response: { data: { id } },
  });

test("another status than the recorded one: the file has both, and both answers", async () => {
  const text = fileOf(
    await runAgainst(
      asRecorded(({ method, path: url }) =>
        method === "POST" && url === "/api/rooms"
          ? { status: 200, body: { data: { id: "x1", already: true } } }
          : undefined
      )
    )
  );

  assert.match(section(text, 1), /2\. POST \/api\/rooms/u);
  assert.match(
    section(text, 1),
    /It got 200 OK\. The recording has 201 Created\./u
  );
  assert.match(section(text, 2), /HTTP 201 Created[^]*data\.seats: number/u);
  assert.match(
    section(text, 3),
    /HTTP 200 OK[^]*data\.already: true or false/u
  );
  assert.match(section(text, 4), /data\.seats: missing now/u);
  assert.match(section(text, 4), /data\.already: new/u);
});

test("a field that is gone and one of another type: the status is as recorded, and the fields are named", async () => {
  const data = { id: "22222222-2222-4222-8222-222222222222", seats: "4" };

  const text = fileOf(await runAgainst(thirdIs({ body: { data } })));

  assert.match(
    section(text, 1),
    /It got 200 OK, as recorded, but the answer has other fields/u
  );
  assert.match(section(text, 4), /data\.name: missing now/u);
  assert.match(
    section(text, 4),
    /data\.seats: string now, recorded as number/u
  );
  assert.match(section(text, 3), /data\.seats: text, under 20 characters/u);
});

test("a value that a later step sends is not in the answer", async () => {
  const text = fileOf(
    await runAgainst(
      asRecorded(({ path: url }) =>
        url === "/api/rooms" ? { status: 201, body: { data: {} } } : undefined
      )
    )
  );

  assert.match(
    section(text, 1),
    /It got 201 Created, as recorded, but a value that a later step sends is not in the answer/u
  );
  assert.match(section(text, 1), /^It is data\.id, which step 3 sends\.$/mu);
  assert.match(section(text, 4), /data\.id: missing now/u);
});

test("no answer at all: the file says so, with the reason, and does not take another answer for it", async () => {
  const ended = fileOf(await runAgainst(thirdIs({ end: "none" })));
  assert.match(section(ended, 1), /It got no answer\./u);
  assert.match(section(ended, 1), /^The reason: socket hang up\.$/mu);
  assert.match(section(ended, 3), /There is none\./u);
  assert.match(section(ended, 6), /2\. POST \/api\/rooms: 201, as recorded/u);

  const off = await runAgainst(asRecorded(), {
    env: { BASE_URL: "http://127.0.0.1:1" },
  });
  assert.match(section(fileOf(off), 1), /1\. POST \/api\/sign-in/u);
  assert.match(section(fileOf(off), 1), /^The reason: ECONNREFUSED\.$/mu);
});

test("an answer that ends in the middle is told as such", async () => {
  const text = fileOf(
    await runAgainst(
      thirdIs({
        end: "cut",
        headers: { "Content-Type": "text/plain" },
        body: "the first half of it",
      })
    )
  );

  assert.match(section(text, 1), /the connection ended in the middle/u);
  assert.match(section(text, 3), /the whole answer: text, 20 characters/u);
  assert.match(section(text, 3), /ended in the middle of this answer\./u);
});

test("the time limit is over while a step waits for its answer", async () => {
  const ran = await runAgainst(thirdIs({ end: "never" }), {
    args: ["--", "--timeout=400"],
  });

  const text = fileOf(ran);
  assert.match(section(text, 1), /3\. GET \/api\/rooms/u);
  assert.match(section(text, 1), /time limit/u);
  assert.match(section(text, 3), /There is none\./u);
});

test("a certificate that is not trusted: the file says that the call did not get through", async () => {
  const folder = playerProject();
  const site = await ownCertificate(folder);
  try {
    const ran = await runAgainst(asRecorded(), {
      folder,
      env: {
        BASE_URL: site.base,
        NODE_USE_SYSTEM_CA: "",
        NODE_EXTRA_CA_CERTS: "",
      },
    });

    assert.match(
      section(fileOf(ran), 1),
      /no answer: the certificate of the server was refused/u
    );
    // what the tool said before, it still says, and it is the last line: it tells how to repair this
    assert.match(
      ran.stderr,
      /rooms\.failure\.md holds .*\nqadaddy: Node does not trust the certificate .*\n$/u
    );
  } finally {
    await site.stop();
  }
});

test("a variable that is not set: the command names it before it starts, writes no file, and nothing was sent", async () => {
  let calls = 0;
  answerWith(() => {
    calls += 1;
    return {};
  });
  const folder = playerProject();
  const { code, stdout, stderr } = await cli(
    ["run", write(folder, "rooms.har.json", harOf(CHAIN))],
    { cwd: folder, env: { BASE_URL: address(), QADADDY_PASSWORD: undefined } }
  );

  assert.deepEqual([code, stdout, calls], [2, "", 0]);
  assert.match(
    stderr,
    /^qadaddy: Not set in the environment: QADADDY_PASSWORD\./u
  );
  assert.equal(existsSync(path.join(folder, ".qadaddy")), false);
});

test("a chain that cannot be played because a step of it is left out: the file says what to do", async () => {
  const id = "Xk7pQ2aa11bb22";
  const recording = harOf([
    call(1, "GET", "/api/rooms?_rsc=x", {
      response: { id },
      mimeType: "text/x-component",
    }),
    call(2, "GET", `/api/rooms/${id}`),
  ]);
  const text = fileOf(
    await runAgainst(asRecorded(), {
      recordings: { "rooms.har.json": recording },
    })
  );

  assert.match(
    section(text, 1),
    /^This chain cannot be replayed as recorded\. Remove step 2 in the panel to get a script that runs the rest\.$/mu
  );
  assert.ok(!text.includes(id));
});

test("a call of the clean-up is not sent because it is not sure who made the record: the file says so", async () => {
  const recording = harOf(
    [
      makes(1, "11111111-1111-4111-8111-111111111111"),
      call(2, "DELETE", "/api/rooms/11111111-1111-4111-8111-111111111111"),
    ],
    { cleanUp: ["1:DELETE"] }
  );
  const text = fileOf(
    await runAgainst(() => ({ status: 201, body: { data: { id: ".." } } }), {
      recordings: { "rooms.har.json": recording },
    })
  );

  assert.match(section(text, 1), /^It was not sent: it is not sure that/mu);
  assert.match(section(text, 3), /There is none\./u);
});

test("a call of the clean-up fails: the file names that call and says that it is the clean-up", async () => {
  const recording = harOf(ROOMS, { cleanUp: ["4:DELETE", "5:DELETE"] });
  const ids = { rooms: "room-live-1", assets: "asset-live-1" };
  const api = ({ method, path: url }: { method: string; path: string }) => {
    const kind = url.includes("assets") ? "assets" : "rooms";
    const record = { id: ids[kind], name: "Board room" };
    if (method === "DELETE" && kind === "assets") {
      return { status: 409, body: { error: "The asset is in use" } };
    }
    const isList = method === "GET" && url.endsWith("rooms");
    return {
      status: method === "POST" ? 201 : 200,
      body: { data: isList ? [record] : record },
    };
  };

  const text = fileOf(
    await runAgainst(api, { recordings: { "rooms.har.json": recording } })
  );

  assert.match(section(text, 1), /part of the clean-up/u);
  assert.match(
    section(text, 1),
    /5\. DELETE \/api\/assets|5\. DELETE \/assets/u
  );
  assert.match(
    section(text, 1),
    /It got 409 Conflict\. The recording has 200/u
  );
  assert.match(section(text, 3), /^error: text, under 20 characters$/mu);
  assert.match(section(text, 7), /remove\("5\. DELETE/u);
  assert.match(section(text, 6), /3\. POST \/assets: 201, as recorded/u);
});

test("of two calls of the clean-up to one collection, the file shows the answer to the one that failed", async () => {
  const [first, second] = [
    "11111111-1111-4111-8111-111111111111",
    "22222222-2222-4222-8222-222222222222",
  ];
  const recording = harOf(
    [
      makes(1, first),
      makes(2, second),
      call(3, "DELETE", `/api/rooms/${first}`, { response: { ok: true } }),
      call(4, "DELETE", `/api/rooms/${second}`, { status: 204, response: "" }),
    ],
    { cleanUp: ["2:DELETE", "3:DELETE"] }
  );
  let made = 0;

  const text = fileOf(
    await runAgainst(
      ({ method, path: url }) => {
        if (method === "DELETE") {
          const name = url.endsWith("2") ? "second" : "first";
          return { status: 200, body: { [name]: true } };
        }
        made += 1;
        return { status: 201, body: { data: { id: `live/room ${made}` } } };
      },
      { recordings: { "rooms.har.json": recording } }
    )
  );

  assert.match(section(text, 1), /^4\. DELETE/mu);
  assert.match(section(text, 3), /^DELETE \/api\/rooms\/\{hidden \d\}$/mu);
  assert.match(section(text, 3), /^second: true or false$/mu);
});

test("a call that is sent on to another address: the last answer is the one that counts, and the way is told", async () => {
  const text = fileOf(
    await runAgainst(
      asRecorded(({ path: url }) => {
        if (url.startsWith("/api/rooms/")) {
          return { status: 302, headers: { Location: "/login?next=rooms" } };
        }
        return url.startsWith("/login")
          ? { status: 200, body: { error: "Please sign in" } }
          : undefined;
      })
    )
  );

  assert.match(
    section(text, 3),
    /302 Found, sent on to \/login\?next=\{text, under 20 characters\}/u
  );
  assert.match(section(text, 3), /^error: text, under 20 characters$/mu);
  assert.match(section(text, 1), /It got 200 OK, as recorded, but/u);
});

// ---------- a fault while the file is written ----------

test("a file of a person at that path is not written over: one line says so, and the run ends as it would", async () => {
  const folder = playerProject();
  write(folder, `.qadaddy/${FILE}`, "# My own notes");

  const { code, stdout, stderr } = await runAgainst(GONE, { folder });

  assert.equal(code, 1);
  assert.match(stdout, /The server answered 404/u);
  assert.equal(filesIn(folder)[FILE], "# My own notes");
  assert.match(
    stderr,
    /^qadaddy: rooms\.har\.json: Step 1 signs in: [^\n]+\nqadaddy: \S*rooms\.failure\.md was not written: there is a file of this name that qadaddy did not make\. The result of the test is the same\.\n$/u
  );
});

test(
  "a folder that cannot be written to at the end changes nothing but one line",
  { skip: process.getuid?.() === 0 ? "root may write everywhere" : false },
  async () => {
    const folder = playerProject();
    const own = path.join(folder, ".qadaddy");
    const { code, stdout, stderr, files } = await runAgainst(
      asRecorded(({ path: url }) => {
        if (!url.startsWith("/api/rooms/")) {
          return;
        }
        chmodSync(own, 0o555);
        return { status: 404 };
      }),
      { folder }
    );
    chmodSync(own, 0o755);

    assert.equal(code, 1);
    assert.deepEqual(files, {});
    assert.match(stdout, /The server answered 404/u);
    assert.match(stderr, /was not written: EACCES\. The result/u);
  }
);

test("answers that cannot be read back change nothing but one line", async () => {
  const folder = playerProject();
  const tmp = path.join(folder, "tmp");
  const spoiling = thirdIs({ status: 404 });
  const ran = await runAgainst(
    (asked) => {
      for (const name of readdirSync(tmp)) {
        writeFileSync(path.join(tmp, name, "spoiled"), "not a sealed text");
      }
      return spoiling(asked);
    },
    { folder }
  );

  assert.equal(ran.code, 1);
  assert.match(ran.stdout, /^failed rooms\.spec\.ts$/mu);
  assert.deepEqual([ran.files, ran.left], [{}, []]);
  assert.match(
    ran.stderr,
    /^qadaddy: rooms\.har\.json: Step 1 signs in: [^\n]+\nqadaddy: No file for an AI tool was written: [^\n]+\. The result of the tests is the same\.\n$/u
  );
});

test("without a temporary folder the tests run as always, and a failed one says what is missing", async () => {
  for (const [api, expected] of [
    [GONE, 1],
    [asRecorded(), 0],
  ] as const) {
    const { code, stderr, files } = await runAgainst(api, {
      env: { TMPDIR: "/nowhere/at/all" },
    });

    assert.equal(code, expected);
    assert.deepEqual(files, {});
    const line =
      "qadaddy: No file for an AI tool was written: ENOENT. The result of the tests is the same.\n";
    assert.equal(stderr, expected === 0 ? SIGNS_IN : `${SIGNS_IN}${line}`);
  }
});

test("an answer in a form that nobody can read does not stop the file", async () => {
  const deep = `${"[".repeat(200_000)}${"]".repeat(200_000)}`;
  const { code, stderr } = await runAgainst(
    thirdIs({ status: 500, body: deep })
  );

  assert.equal(code, 1);
  assert.ok(stderr.startsWith(SIGNS_IN), stderr);
  assert.equal(stderr.split("\n").length, 3, stderr);
});

test("a recording of another tool with calls that no script can send gets its file too", async () => {
  const page = harEntry({ url: "data:text/plain,x", response: "x" });
  const har = JSON.stringify({ log: { entries: [page, ...CHAIN] } });

  const text = fileOf(
    await runAgainst(GONE, { recordings: { "other.har": har } })
  );

  assert.match(section(text, 1), /3\. GET \/api\/rooms/u);
});

// ---------- on the way out of Playwright ----------

test("an answer never stands readable in the temporary folder, and only with the key of the run can it be read", () => {
  const before = new Set(readdirSync(tmpdir()));
  const box = makeBox();
  const played = {
    file: "/a/rooms.spec.ts",
    retry: 0,
    repeat: 0,
    status: "failed",
    errors: [{ message: `Error: ${LIVE_TOKEN}`, stack: "" }],
    calls: [],
  };
  try {
    putInBox(box.address, [played]);

    const [key = "", folder = ""] = box.address.split(":");
    assert.ok(!before.has(path.basename(folder)));
    const [name = "", ...others] = readdirSync(folder);
    assert.equal(others.length, 0);
    const bytes = readFileSync(path.join(folder, name));
    for (const encoding of ["latin1", "base64"] as const) {
      assert.ok(!bytes.toString(encoding).includes(LIVE_TOKEN));
      assert.ok(!bytes.toString(encoding).includes(key));
    }
    assert.deepEqual(box.read(), [played]);
    putInBox(`${"ab".repeat(32)}:${folder}`, [played]);
    assert.throws(() => box.read());
  } finally {
    box.remove();
  }
  assert.ok(!existsSync(box.address.split(":")[1] ?? ""));
});

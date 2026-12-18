// The refusal test, run by the real Playwright: a sign-in at another address, wrong accounts, a site that does not answer, and the package.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, before, after } from "node:test";

import { fromHar, refusalTest } from "../../extension/lib/recording.ts";
import type { Entry, Recording } from "../../extension/lib/types.ts";
import {
  get,
  parse,
  stringOf as textOf,
  fieldOf,
} from "../../extension/test/helpers.ts";
import { brokenSite, listen } from "./proxy.ts";
import { ranOf } from "./reading.ts";
import {
  ROOT,
  NODE_MODULES,
  FIRST,
  SECOND,
  ENV,
  BOTH,
  cleanEnv,
  fixture,
  save,
  exec,
  run,
  writtenIn,
} from "./refusals-shared.ts";
import { build, start } from "./site.ts";
import type { Site } from "./site.ts";

let dir: string;
let app: Site;

before(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "qadaddy-refusals-"));
  if (!process.env.SKIP_BUILD) {
    build();
  }
  app = await start(path.join(dir, "refusals.db"), { AUTH_RATE_LIMIT: "off" });
  for (const account of [FIRST, SECOND]) {
    const response = await fetch(`${app.base}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: app.base },
      body: JSON.stringify(account),
    });
    assert.equal(response.status, 200, await response.text());
  }
});

after(async () => {
  await app?.stop();
  rmSync(dir, { recursive: true, force: true });
});

/** A project with Playwright and these recordings, as the panel saves them. */
const makeProject = (recordings: Record<string, Recording>): string => {
  const folder = path.join(dir, randomUUID());
  mkdirSync(folder);
  symlinkSync(NODE_MODULES, path.join(folder, "node_modules"));
  writeFileSync(path.join(folder, "package.json"), '{"private":true}');
  for (const [name, recording] of Object.entries(recordings)) {
    writeFileSync(path.join(folder, `${name}.har.json`), save(recording));
  }
  return folder;
};

// ---------- a recording without its sign-in ----------

test("a site whose sign-in is at another address: the call that the page sent before it is no false alarm, and a hole behind it is found", async () => {
  const TOKEN = "Bearer token-from-elsewhere-123";
  const ask = (
    operationName: string,
    at: number,
    isSignedIn: boolean,
    data: object,
    setCookie?: string
  ): Entry => ({
    startedDateTime: new Date(Date.UTC(2026, 11, 14, 18, 0, at)).toISOString(),
    time: 5,
    request: {
      method: "POST",
      url: "http://localhost:3000/graphql",
      headers: [
        { name: "Content-Type", value: "application/json" },
        { name: "Accept-Encoding", value: "gzip" },
        ...(at > 0 ? [{ name: "Cookie", value: "visit=abc" }] : []),
        ...(isSignedIn ? [{ name: "Authorization", value: TOKEN }] : []),
      ],
      postData: {
        mimeType: "application/json",
        text: JSON.stringify({
          operationName,
          query: `query ${operationName} { x }`,
          variables: { at },
        }),
      },
    },
    response: {
      status: 200,
      headers: setCookie ? [{ name: "Set-Cookie", value: setCookie }] : [],
      content: { mimeType: "application/json", text: JSON.stringify({ data }) },
    },
  });
  const entries = [
    ask("Hello", 0, false, { a: 1 }, "visit=abc; Path=/"),
    ask("Flags", 1, false, { a: 1 }),
    ask("Me", 2, true, { a: 1 }),
    ask("Notes", 3, true, { a: 1 }),
    ask("Flags", 4, true, { a: 1 }),
  ];
  const folder = makeProject({});
  writeFileSync(
    path.join(folder, "app.har.json"),
    save(fromHar(JSON.stringify({ log: { entries } })))
  );
  const siteWith = (open: string[]) =>
    listen((call, response) => {
      const operationName = textOf(
        get(parse(call.body), "operationName"),
        "the name of the operation"
      );
      const isOpen =
        call.headers.authorization === TOKEN || open.includes(operationName);
      response
        .writeHead(200, {
          "Content-Type": "application/json",
          ...(operationName === "Hello"
            ? { "Set-Cookie": "visit=new; Path=/" }
            : {}),
        })
        .end(
          isOpen
            ? '{"data":{"a":1}}'
            : '{"errors":[{"message":"Unauthorized"}]}'
        );
    });
  const play = async (open: string[]) => {
    const site = await siteWith(open);
    try {
      return await run(folder, ["app"], {
        QADADDY_AUTHORIZATION: TOKEN,
        BASE_URL: site.base,
      });
    } finally {
      await site.stop();
    }
  };

  const strict = await play(["Hello"]);
  const healthy = await play(["Hello", "Flags"]);
  const broken = await play(["Hello", "Flags", "Me"]);

  // The recording shows that the page gets Flags before the sign-in. A site that refuses it there fails at the real call, not at a refused one.
  assert.doesNotMatch(strict.printed, /was NOT refused/u);
  assert.match(
    healthy.printed,
    /qadaddy: app\.har\.json: The recording holds no sign-in/u
  );
  assert.match(
    healthy.printed,
    /Of 5 recorded calls 3 are tested\. 1 is left out, and the reasons are listed\. 1 was sent without a session/u
  );
  assert.deepEqual(healthy.printed.match(/Step \d+, .* was NOT refused .*/gu), [
    "Step 5, POST /graphql Flags, was NOT refused without sign-in.",
  ]);
  assert.match(
    healthy.printed,
    /The page sends this call before the sign-in too, so it may be open on purpose\./u
  );
  assert.deepEqual(broken.printed.match(/Step \d+, .* was NOT refused .*/gu), [
    "Step 3, POST /graphql Me, was NOT refused without sign-in.",
    "Step 5, POST /graphql Flags, was NOT refused without sign-in.",
  ]);
  assert.equal(
    broken.printed.match(/The page sends this call before the sign-in too/gu)
      ?.length,
    1
  );
});

// ---------- accounts, and a site that does not answer ----------

test("the wrong password of the second account, and one account twice, are said in a clear line", async () => {
  const folder = makeProject({ csrf: fixture("csrf") });

  const wrong = await run(folder, ["csrf"], {
    ...BOTH,
    QADADDY_PASSWORD_2: "a-wrong-password",
    BASE_URL: app.base,
  });
  const twice = await run(folder, ["csrf"], {
    ...BOTH,
    QADADDY_EMAIL_2: FIRST.email,
    BASE_URL: app.base,
  });

  assert.equal(wrong.code, 1);
  assert.match(
    wrong.printed,
    /NOT tested as another user: step 13, POST \/api\/rooms\/\*\/assets\.\s+The second user could not do step 1 \(POST \/api\/auth\/sign-in\/email\) itself: the site answered 401\. Check QADADDY_EMAIL_2 and QADADDY_PASSWORD_2\./u
  );
  assert.doesNotMatch(wrong.printed + writtenIn(folder), /a-wrong-password/u);
  assert.equal(twice.code, 2);
  assert.equal(
    twice.printed,
    "qadaddy: csrf.har.json: QADADDY_EMAIL_2 is the account of the first user. Set it to another account, or a call as another user proves nothing.\n"
  );
});

test("a refused call that gets no answer is not a refusal, and its cookie and token are not printed", async () => {
  // Hangs up on every write without a token, and passes the rest on.
  const site = await brokenSite(app, "none");
  const gate = await listen(async (call, response) => {
    if (
      call.method === "POST" &&
      !call.url.startsWith("/api/auth/") &&
      !call.headers["x-csrf-token"]
    ) {
      response.destroy();
      return;
    }
    const answer = await fetch(site.base + call.url, {
      method: call.method,
      headers: Object.fromEntries(
        Object.entries(call.headers)
          .filter(
            ([name]) => !["host", "connection", "content-length"].includes(name)
          )
          .map(([name, value]) => [name, String(value)])
      ),
      ...(call.body ? { body: call.body } : {}),
    });
    response
      .writeHead(answer.status, {
        "content-type": "application/json",
        "set-cookie": answer.headers.getSetCookie(),
      })
      .end(await answer.text());
  });
  try {
    const folder = makeProject({ csrf: fixture("csrf") });
    const { code, printed } = await run(folder, ["csrf"], {
      ...ENV,
      BASE_URL: gate.base,
    });

    assert.equal(code, 1);
    assert.match(
      printed,
      /Step 7, POST \/api\/assets: it is not clear whether this is refused without the CSRF token\.\s+It was sent by the first user, signed in, without the CSRF token, and there was no answer\./u
    );
    assert.doesNotMatch(
      printed + writtenIn(folder),
      /session_token=|Call log/u
    );
  } finally {
    await gate.stop();
    await site.stop();
  }
});

// ---------- the file, and the package ----------

test("the refusal tests of all chains pass a strict tsc", async () => {
  const folder = makeProject({});
  for (const name of ["csrf", "api-key", "share", "action", "signin"]) {
    writeFileSync(
      path.join(folder, `${name}.spec.ts`),
      refusalTest(fixture(name)).text
    );
  }
  writeFileSync(
    path.join(folder, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        noUncheckedIndexedAccess: true,
        noEmit: true,
        skipLibCheck: true,
        module: "nodenext",
        types: [],
      },
      include: ["*.spec.ts"],
    })
  );

  const result = await ranOf(
    exec(process.execPath, [
      path.join(NODE_MODULES, "typescript/bin/tsc"),
      "-p",
      folder,
    ])
  );

  assert.equal(result.stdout + result.stderr, "");
});

test("the tool works from its packed file, installed in an empty folder: a healthy site passes, a fault is found", async () => {
  const folder = path.join(dir, randomUUID());
  mkdirSync(folder);
  const npmEnv = Object.fromEntries(
    Object.entries(cleanEnv).filter(([name]) => !/^npm_/iu.test(name))
  );
  // Without --ignore-scripts npm would build dist/ again, under the other spec files that use it at the same time.
  const [packedFile] = [
    parse(
      await fieldOf(
        exec(
          "npm",
          ["pack", "--json", "--ignore-scripts", "--pack-destination", folder],
          { cwd: ROOT, env: npmEnv }
        ),
        "stdout"
      )
    ),
  ].flat();
  const filename = textOf(
    get(packedFile, "filename"),
    "the name of the packed file"
  );
  writeFileSync(path.join(folder, "package.json"), '{"private":true}');
  await exec(
    "npm",
    ["install", "-D", "--offline", "--no-audit", "--no-fund", `./${filename}`],
    { cwd: folder, env: npmEnv }
  );
  for (const name of ["@playwright", "playwright", "playwright-core"]) {
    symlinkSync(
      path.join(NODE_MODULES, name),
      path.join(folder, "node_modules", name)
    );
  }
  writeFileSync(path.join(folder, "csrf.har.json"), save(fixture("csrf")));
  const packed = [
    path.join(folder, "node_modules/qadaddy/dist/cli/qadaddy.js"),
  ];
  const site = await brokenSite(app, "write");
  try {
    const healthy = await run(
      folder,
      ["csrf"],
      { ...BOTH, BASE_URL: app.base },
      [],
      packed
    );
    const broken = await run(
      folder,
      ["csrf"],
      { ...BOTH, BASE_URL: site.base },
      [],
      packed
    );

    assert.equal(healthy.code, 0, healthy.printed);
    assert.equal(broken.code, 1, broken.printed);
    assert.match(
      broken.printed,
      /Step 13, POST \/api\/rooms\/\*\/assets, was NOT refused as another user/u
    );
  } finally {
    await site.stop();
  }
});

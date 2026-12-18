// The refusal test (qadaddy run --refusals) with the real Playwright: against the built site, where every call that must be
// refused is refused, and against the same site with one fault (brokenSite in proxy.ts), which the run has to name.
// Both accounts are made here. Needs no browser. Run alone:
//   node --test tests/refusals.spec.ts

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { test, before, after } from "node:test";

import { refusalTest } from "../../extension/lib/recording.ts";
import type { Entry, Recording } from "../../extension/lib/types.ts";
import {
  get,
  itemAt,
  recordOf,
  stringOf as textOf,
  there,
  fieldOf,
} from "../../extension/test/helpers.ts";
import { brokenSite } from "./proxy.ts";
import type { Fault } from "./proxy.ts";
import {
  NODE_MODULES,
  FIRST,
  SECOND,
  ENV,
  BOTH,
  fixture,
  save,
  run,
  inReport,
  writtenIn,
} from "./refusals-shared.ts";
import { build, start } from "./site.ts";
import type { Site } from "./site.ts";

let dir: string;
let app: Site;

before(async () => {
  dir = mkdtempSync(nodePath.join(tmpdir(), "qadaddy-refusals-"));
  if (!process.env.SKIP_BUILD) {
    build();
  }
  app = await start(nodePath.join(dir, "refusals.db"), {
    AUTH_RATE_LIMIT: "off",
  });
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

/** The recording with a `GET` of `path` after the call that `isBefore` finds, sent with the same cookie. `path` gets the address of that call. */
const withRead = (
  recording: Recording,
  isBefore: (entry: Entry) => boolean,
  path: (url: URL) => string
): Recording => {
  const at = recording.entries.findIndex(isBefore);
  const { request, response, ...rest } = itemAt(recording.entries, at);
  const url = path(new URL(request.url));
  const read = {
    ...rest,
    request: {
      method: "GET",
      url,
      headers: there(request.headers, "headers").filter(({ name }) =>
        /^cookie$/iu.test(name)
      ),
    },
    response: { ...response, status: 200 },
  };
  return {
    ...recording,
    entries: recording.entries.toSpliced(at + 1, 0, read),
  };
};
const addsAsset = ({ request }: Entry): boolean =>
  /\/api\/rooms\/[^/]+\/assets$/u.test(request.url);
// The page of the demo never asks for one room. A `GET` of it stands here as a page would send it.
const shareWithRoom = () =>
  withRead(fixture("share"), addsAsset, ({ href }) =>
    href.replace(/\/assets$/u, "")
  );

const RECORDINGS = {
  csrf: () => fixture("csrf"),
  "api-key": () => fixture("api-key"),
  share: shareWithRoom,
};

/** A project with Playwright and these recordings, as the panel saves them. */
const makeProject = (recordings: Record<string, Recording>): string => {
  const folder = nodePath.join(dir, randomUUID());
  mkdirSync(folder);
  symlinkSync(NODE_MODULES, nodePath.join(folder, "node_modules"));
  writeFileSync(nodePath.join(folder, "package.json"), '{"private":true}');
  for (const [name, recording] of Object.entries(recordings)) {
    writeFileSync(nodePath.join(folder, `${name}.har.json`), save(recording));
  }
  return folder;
};

// ---------- the healthy site ----------

test("the CSRF, the API key and the share chain run twice on one database, all pass, and no healthy call is reported", async () => {
  const folder = makeProject(
    Object.fromEntries(
      Object.entries(RECORDINGS).map(([name, make]) => [name, make()])
    )
  );
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const { code, printed } = await run(folder, Object.keys(RECORDINGS), {
      ...BOTH,
      BASE_URL: app.base,
    });

    assert.equal(code, 0, printed);
    assert.match(printed, /3 passed/u);
    assert.doesNotMatch(printed, /skipped|NOT/u);
  }
});

test("a site that replaces the session cookie part-way passes too", async () => {
  const rotating = await start(nodePath.join(dir, "rotating.db"), {
    AUTH_RATE_LIMIT: "off",
    AUTH_ROTATE_SESSION: "on",
  });
  try {
    for (const account of [FIRST, SECOND]) {
      await fetch(`${rotating.base}/api/auth/sign-up/email`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: rotating.base },
        body: JSON.stringify(account),
      });
    }

    const { code, printed } = await run(
      makeProject({ csrf: fixture("csrf") }),
      ["csrf"],
      { ...BOTH, BASE_URL: rotating.base }
    );

    assert.equal(code, 0, printed);
  } finally {
    await rotating.stop();
  }
});

test("without a second account the other kinds pass, and the run says what is not tested: in the command, in the list and in the summary", async () => {
  const folder = makeProject({ csrf: fixture("csrf") });

  const { code, printed } = await run(folder, ["csrf"], {
    ...ENV,
    BASE_URL: app.base,
  });

  assert.equal(code, 0, printed);
  assert.match(
    printed,
    /^qadaddy: csrf\.har\.json: NOT tested as another user: 3 calls\. Set QADADDY_EMAIL_2 and QADADDY_PASSWORD_2 to a second test account\.$/mu
  );
  assert.match(
    printed,
    /^\s+- .* › NOT tested as another user: 3 calls\. Set QADADDY_EMAIL_2 and QADADDY_PASSWORD_2/mu
  );
  assert.match(printed, /1 skipped\s+1 passed/u);
  assert.doesNotMatch(printed, /refuses calls .*as another user/u);
});

test("get-session answers 200 without sign-in: it is named with both explanations, and passes once it is marked", async () => {
  const recording = withRead(
    fixture("csrf"),
    addsAsset,
    ({ origin }) => `${origin}/api/auth/get-session`
  );
  const mark = "no sign-in: GET /api/auth/get-session";
  const folder = makeProject({
    open: recording,
    marked: { ...recording, refusals: { statuses: {}, openCalls: [mark] } },
  });

  const open = await run(folder, ["open"], { ...BOTH, BASE_URL: app.base });
  const marked = await run(folder, ["marked"], { ...BOTH, BASE_URL: app.base });

  assert.equal(open.code, 1, open.printed);
  assert.equal(open.printed.match(/was NOT refused/gu)?.length, 1);
  assert.match(
    open.printed,
    /Step 14, GET \/api\/auth\/get-session, was NOT refused without sign-in\./u
  );
  assert.match(
    open.printed,
    /security bug: anyone can read this without signing in/u
  );
  assert.match(
    open.printed,
    /If this call is meant to be open to everyone, add this to "Calls not to check"/u
  );
  assert.ok(open.printed.includes(mark));
  assert.equal(marked.code, 0, marked.printed);
});

// ---------- the same site with one fault ----------

// fault: [the first call that the run names, what it says, the kind of every call it names]
const FAULTS: Record<
  Exclude<Fault, "none">,
  [first: string, words: RegExp, mark: RegExp]
> = {
  "sign-in": [
    "Step 4, GET /api/assets, was NOT refused without sign-in",
    /anyone can read this without signing in/u,
    /no sign-in: /u,
  ],
  token: [
    "Step 7, POST /api/assets, was NOT refused without the CSRF token",
    /another website can make the browser of a signed-in user send this call/u,
    /no CSRF token: /u,
  ],
  read: [
    "Step 14, GET /api/rooms/*, was NOT refused as another user",
    /one user can read what belongs to another user/u,
    /other user: GET /u,
  ],
  write: [
    "Step 13, POST /api/rooms/*/assets, was NOT refused as another user",
    /one user can change what belongs to another user/u,
    /other user: (?:POST|DELETE) /u,
  ],
};

for (const fault of ["sign-in", "token", "read", "write"] as const) {
  const [first, words, mark] = FAULTS[fault];
  test(`a site with the fault "${fault}": the run fails at the right step in plain words, names nothing else, and no secret is printed or written`, async () => {
    const folder = makeProject({ share: shareWithRoom() });
    const site = await brokenSite(app, fault);
    try {
      const { code, printed } = await run(
        folder,
        ["share"],
        { ...BOTH, BASE_URL: site.base },
        ["--reporter=list,html"]
      );

      assert.equal(code, 1, printed);
      const open = there(
        printed.match(/Step \d+, .* was NOT refused .*/gu),
        "a call that was not refused"
      );
      assert.ok(open[0].startsWith(first), open.join("\n"));
      assert.match(printed, words);
      assert.doesNotMatch(printed, /not clear whether/u);
      const marks = there(
        printed.match(/^\s+(?:no sign-in|no CSRF token|other user): .*$/gmu),
        "the marks"
      );
      assert.equal(marks.length, open.length);
      for (const line of marks) {
        assert.match(line, mark);
      }

      const all = printed + writtenIn(folder);
      assert.ok(
        all.includes("was NOT refused") &&
          inReport(
            readFileSync(
              nodePath.join(folder, "playwright-report/index.html"),
              "utf-8"
            )
          )
            .join("")
            .includes("was NOT refused"),
        "the packed report was read"
      );
      const secrets = new Set([
        FIRST.password,
        SECOND.password,
        ...site.answers
          .filter((text) => !text.startsWith('{"error"'))
          .flatMap((text) =>
            [
              ...text.matchAll(
                /"(?:csrfToken|token|key)":"(?<value>[^"]+)"|session_token=(?<session>[^;]+)/gu
              ),
            ].map(([, token, cookie]) => there(token ?? cookie, "a secret"))
          ),
      ]);
      assert.ok(secrets.size >= 6);
      for (const secret of secrets) {
        assert.ok(
          !all.includes(secret) && !all.includes(decodeURIComponent(secret)),
          "a secret is printed or written"
        );
      }
    } finally {
      await site.stop();
    }
  });
}

test("one run names every hole of a site that checks no token, to the last step", async () => {
  const recording = shareWithRoom();
  const folder = makeProject({ share: recording });
  const site = await brokenSite(app, "token");
  try {
    const { printed } = await run(folder, ["share"], {
      ...ENV,
      BASE_URL: site.base,
    });

    const wanted = refusalTest(recording)
      .calls.filter(({ kind }) => kind === "no CSRF token")
      .map(
        ({ index, call }) =>
          `Step ${index + 1}, ${call}, was NOT refused without the CSRF token.`
      );
    assert.equal(wanted.length, 5);
    assert.deepEqual(
      [...new Set(printed.match(/Step \d+, .* was NOT refused .*/gu))],
      wanted
    );
    assert.match(
      printed,
      /Step 13 itself then answered 409 instead of 201\. This can come from a call that should have been refused and went through before it: step 13 without the CSRF token\./u
    );
  } finally {
    await site.stop();
  }
});

test("a fault that only looks like a refusal is found: without its own token the second user gets a 403, and the room is open", async () => {
  const site = await brokenSite(app, "write");
  const signIn = async ({ email, password }: typeof FIRST): Promise<string> => {
    const response = await fetch(`${site.base}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: site.base },
      body: JSON.stringify({ email, password }),
    });
    return response.headers
      .getSetCookie()
      .map((line) => line.split(";")[0])
      .join("; ");
  };
  const send = async (
    path: string,
    headers: Record<string, string>,
    body?: object
  ): Promise<{ status: number; data?: unknown }> => {
    const response = await fetch(site.base + path, {
      method: body ? "POST" : "GET",
      headers: {
        "Content-Type": "application/json",
        Origin: site.base,
        ...headers,
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return {
      status: response.status,
      ...recordOf(await response.json(), "the answer"),
    };
  };
  try {
    const [first, second] = await Promise.all([signIn(FIRST), signIn(SECOND)]);
    const tokenOf = async (Cookie: string): Promise<string> =>
      textOf(
        get(await fieldOf(send("/api/csrf", { Cookie }), "data"), "csrfToken"),
        "the CSRF token"
      );
    const [tokenOfFirst, tokenOfSecond] = await Promise.all([
      tokenOf(first),
      tokenOf(second),
    ]);
    const room = get(
      await fieldOf(
        send(
          "/api/rooms",
          { Cookie: first, "X-CSRF-Token": tokenOfFirst },
          { name: "Open" }
        ),
        "data"
      ),
      "id"
    );
    const assetId = get(
      await fieldOf(
        send(
          "/api/assets",
          { Cookie: second, "X-CSRF-Token": tokenOfSecond },
          { type: "clock", name: "Mine", timezone: "UTC" }
        ),
        "data"
      ),
      "id"
    );
    const add = (headers: Record<string, string>) =>
      send(
        `/api/rooms/${room}/assets`,
        { Cookie: second, ...headers },
        { assetId }
      );
    assert.equal(
      await fieldOf(add({}), "status"),
      403,
      "this looks like a refusal"
    );
    assert.equal(
      await fieldOf(add({ "X-CSRF-Token": tokenOfFirst }), "status"),
      403,
      "and this too"
    );
    assert.equal(
      await fieldOf(add({ "X-CSRF-Token": tokenOfSecond }), "status"),
      201,
      "but the room is open"
    );

    const { code, printed } = await run(
      makeProject({ csrf: fixture("csrf") }),
      ["csrf"],
      { ...BOTH, BASE_URL: site.base }
    );

    assert.equal(code, 1);
    assert.match(
      printed,
      /Step 13, POST \/api\/rooms\/\*\/assets, was NOT refused as another user\.\s+It was sent by the second user, signed in with QADADDY_EMAIL_2, with the record of the first user from step 10, and the site answered 201\./u
    );
  } finally {
    await site.stop();
  }
});

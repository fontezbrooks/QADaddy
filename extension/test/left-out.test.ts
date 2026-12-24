// Steps a script cannot replay (Next.js Server Actions, page fetches, any text/x-component answer):
// how they are found, that nothing of them reaches the script, and what happens when a later step
// needs a value only one of them returned. Hand-built cases; the recorded one is demo-action.test.ts.

import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

import {
  blockers,
  cookieNote,
  generateBash,
  generateTypeScript,
} from "../lib/codegen.ts";
import { correlate } from "../lib/correlate.ts";
import { leftOutReason, toSteps } from "../lib/har.ts";
import type { Entry, NamedValue, Step } from "../lib/types.ts";
import { get, makeStep, stringOf, failureOf } from "./helpers.ts";

const run = promisify(execFile);
const API = "https://api.test";
const ACTION = "Next.js Server Action: test";
const THING_ID = "thing-4f9a2c7e11";
const hasBash = (() => {
  try {
    execFileSync("bash", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const entry = ({
  url = `${API}/`,
  method = "POST",
  headers = [],
  mimeType = "application/json",
  text = "{}",
}: {
  url?: string;
  method?: string;
  headers?: NamedValue[];
  mimeType?: string;
  text?: string;
} = {}): Entry => ({
  _resourceType: "fetch",
  startedDateTime: "2026-12-14T18:00:00.000Z",
  request: { method, url, headers },
  response: { status: 200, content: { mimeType, text } },
});
const leftOut = (step: Step, reason = ACTION): Step => ({
  ...step,
  leftOut: reason,
});
const generateBoth = (steps: Step[]): [bash: string, ts: string] => {
  const { links } = correlate(steps);
  return [generateBash(steps, links), generateTypeScript(steps, links)];
};
// create a thing (JSON) -> a Server Action whose answer holds a new id -> a JSON call that sends that id
const actionReturning = (id: string): Step =>
  leftOut({
    ...makeStep({ method: "POST", url: `${API}/` }),
    responseBody: `0:{"a":"$@1"}\n1:{"id":"${id}"}\n`,
  });
const blockedChain = () => [
  makeStep({
    method: "POST",
    url: `${API}/projects`,
    body: { name: "Demo" },
    response: { id: "project-77aa01bc" },
  }),
  actionReturning(THING_ID),
  makeStep({ url: `${API}/things/${THING_ID}` }),
];

// ---------- which entries are left out ----------

test("a request with a Next-Action header is a Server Action, whatever the case of the header name or the answer", () => {
  for (const name of ["Next-Action", "next-action", "NEXT-ACTION"]) {
    assert.match(
      stringOf(
        leftOutReason(
          entry({
            headers: [
              { name, value: "60b8824684eafee0e3de6f1af24522fe52c038ae69" },
            ],
          })
        ),
        "the reason"
      ),
      /^Next\.js Server Action: /u
    );
  }
  assert.match(
    stringOf(
      leftOutReason(
        entry({
          headers: [{ name: "next-action", value: "x" }],
          mimeType: "text/x-component",
        })
      ),
      "the reason"
    ),
    /^Next\.js Server Action: /u
  );
});

test("a ?_rsc= fetch is a page fetch, and any other text/x-component answer is left out too", () => {
  const page = entry({
    method: "GET",
    url: `${API}/?_rsc=abc`,
    mimeType: "text/x-component; charset=utf-8",
  });
  const failedPage = {
    ...entry({
      method: "GET",
      url: `${API}/?_rsc=abc`,
      headers: [{ name: "RSC", value: "1" }],
    }),
    response: { status: 0, content: {} },
  };

  assert.match(
    stringOf(leftOutReason(page), "the reason"),
    /^Next\.js page fetch \(\?_rsc=\): /u
  );
  assert.match(
    stringOf(leftOutReason(failedPage), "the reason"),
    /^Next\.js page fetch \(\?_rsc=\): /u
  );
  assert.match(
    stringOf(
      leftOutReason(
        entry({
          method: "GET",
          url: `${API}/feed`,
          mimeType: "text/x-component",
        })
      ),
      "the reason"
    ),
    /text\/x-component/u
  );
});

test("a JSON call is not left out, even to the page URL or with an _rsc parameter", () => {
  assert.equal(leftOutReason(entry()), null);
  assert.equal(
    leftOutReason(entry({ method: "GET", url: `${API}/feed?_rsc=abc` })),
    null
  );
  assert.equal(
    leftOutReason(
      entry({ headers: [{ name: "X-Next-Action-Count", value: "2" }] })
    ),
    null
  );
});

test("a left-out entry is still a step, with its reason, and the others have none", () => {
  const steps = toSteps([
    entry({ url: `${API}/api/rooms` }),
    entry({
      headers: [{ name: "next-action", value: "abc" }],
      mimeType: "text/x-component",
      text: "0:{}\n",
    }),
  ]);

  assert.deepEqual(
    steps.map(({ leftOut: reason }) => reason === null),
    [true, false]
  );
});

// ---------- nothing of a left-out step reaches the script ----------

test("a left-out step adds no cookie, no secret variable and no base URL to the script", () => {
  const steps = [
    makeStep({ url: `${API}/things`, response: { items: [] } }),
    leftOut({
      ...makeStep({
        method: "POST",
        url: "https://other.test/act?api_key=k-12345",
        headers: [
          { name: "Cookie", value: "sid=abc" },
          { name: "Authorization", value: "Bearer zzz" },
        ],
        body: { password: "hunter2" },
      }),
      setCookies: ["sid"],
    }),
  ];

  assert.equal(cookieNote(steps), "");
  for (const script of generateBoth(steps)) {
    assert.doesNotMatch(
      script,
      /QADADDY_COOKIE|JAR|QADADDY_API_KEY|QADADDY_AUTHORIZATION|QADADDY_PASSWORD|BASE_URL_2|other\.test\/act\?|hunter2|k-12345/u
    );
    assert.ok(
      script.includes(
        "2. Left out: POST /act?api_key=… (Next.js Server Action: test)"
      ),
      script
    );
    assert.ok(script.includes("replays 1 recorded request."));
    assert.ok(script.includes("1 more was left out"));
  }
});

test("the response printed at the end of the bash script is that of the last step it sends", () => {
  const steps = [
    makeStep({ url: `${API}/things`, response: { items: [] } }),
    actionReturning("x"),
  ];

  const [bash, ts] = generateBoth(steps);

  assert.ok(bash.trimEnd().endsWith(`printf '%s\\n' "$R1"`));
  assert.ok(ts.includes("return { things1 };"));
});

test("a chain of left-out steps only has nothing to replay and says why", () => {
  for (const script of generateBoth([actionReturning("x")])) {
    assert.match(script, /No requests to replay/u);
    assert.ok(
      script.includes("1. Left out: POST / (Next.js Server Action: test)")
    );
    assert.doesNotMatch(script, /curl|fetch\(/u);
  }
});

test("a value in a left-out step links nothing: not as a source and not as a target", () => {
  const steps = [
    makeStep({
      method: "POST",
      url: `${API}/projects`,
      response: { id: "project-77aa01bc" },
    }),
    leftOut({
      ...makeStep({
        method: "POST",
        url: `${API}/`,
        body: ["project-77aa01bc", "unknown-99zz88yy"],
      }),
      responseBody: '{"id":"json-answer-1234"}',
    }),
    makeStep({ url: `${API}/things?ref=json-answer-1234` }),
  ];

  const { links, unlinked, blocked } = correlate(steps);

  assert.deepEqual(links, []);
  assert.deepEqual(unlinked, []);
  assert.deepEqual(
    blocked.map(({ toStep, where, fromStep, value }) => ({
      toStep,
      where,
      fromStep,
      value,
    })),
    [{ toStep: 2, where: "query", fromStep: 1, value: "json-answer-1234" }]
  );
});

// ---------- a later step needs a value that only a left-out step returned ----------

test("a value that only the answer of a left-out step held is reported as blocked, not as hard-coded", () => {
  const steps = blockedChain();

  const { links, unlinked, blocked } = correlate(steps);

  assert.deepEqual(unlinked, []);
  assert.deepEqual(
    blocked.map(({ toStep, where, fromStep, value }) => ({
      toStep,
      where,
      fromStep,
      value,
    })),
    [{ toStep: 2, where: "path", fromStep: 1, value: THING_ID }]
  );
  assert.deepEqual(
    blockers(steps, links).map(({ toStep, fromStep }) => [toStep, fromStep]),
    [[2, 1]]
  );
});

for (const [place, step] of Object.entries({
  "query string": makeStep({ url: `${API}/search?thing=${THING_ID}` }),
  body: makeStep({
    method: "POST",
    url: `${API}/search`,
    body: { thing: THING_ID },
  }),
})) {
  test(`a blocked value in the ${place} is named by its place, and the message does not show it`, () => {
    const steps = [actionReturning(THING_ID), step];

    const messages = blockers(steps, correlate(steps).links).map(
      ({ message }) => message
    );

    assert.equal(messages.length, 1);
    assert.match(
      messages.join(","),
      new RegExp(
        `^Step 2 \\((GET /search\\?thing=…|POST /search)\\) sends a value in its ${place} that only the response of step 1 returned`,
        "u"
      )
    );
    assert.doesNotMatch(messages.join(","), new RegExp(THING_ID, "u"));
  });
}

test("a value that was already sent before the left-out step answered is older than the chain: hard-coded, not blocked", () => {
  const steps = [
    makeStep({ url: `${API}/things/${THING_ID}` }),
    actionReturning(THING_ID),
    makeStep({ method: "DELETE", url: `${API}/things/${THING_ID}` }),
  ];
  const sentByTheAction = [
    leftOut({
      ...makeStep({
        method: "POST",
        url: `${API}/`,
        headers: [{ name: "Content-Type", value: "text/plain" }],
      }),
      body: `["${THING_ID}"]`,
      responseBody: `1:{"id":"${THING_ID}"}`,
    }),
    makeStep({ url: `${API}/things/${THING_ID}` }),
  ];

  for (const chain of [steps, sentByTheAction]) {
    const { unlinked, blocked } = correlate(chain);

    assert.deepEqual(blocked, []);
    assert.ok(
      unlinked.length >= 1 && unlinked.every(({ value }) => value === THING_ID)
    );
  }
});

test("a blocked value the script reads from an environment variable does not stop it", () => {
  const token = "tok-5d1e9b3c7a";
  const steps = [
    actionReturning(token),
    makeStep({
      url: `${API}/things?access_token=${token}`,
      headers: [
        { name: "Authorization", value: `Bearer ${token}` },
        { name: "User-Agent", value: token },
      ],
    }),
  ];
  const { links, blocked } = correlate(steps);

  assert.equal(blocked.length, 3);
  assert.deepEqual(
    blockers(steps, links),
    [],
    "a secret is supplied by the user, and a dropped header is not sent"
  );
  for (const script of generateBoth(steps)) {
    assert.doesNotMatch(script, /cannot be replayed/iu);
  }
});

test("a script with a blocked step says so at the top, names both steps, and tells how to get a script that runs", () => {
  const steps = blockedChain();
  const message =
    "Step 3 (GET /things/{recorded value}) sends a value in its URL path that only the response of step 2 returned, and step 2 is left out (Next.js Server Action: test).";

  for (const script of generateBoth(steps)) {
    assert.ok(
      script.includes("This chain cannot be replayed as recorded"),
      script
    );
    assert.ok(script.includes(message), script);
    assert.match(script, /Remove step 3 in the panel/u);
    assert.ok(
      script.indexOf(message) < script.indexOf("BASE_URL"),
      "before anything else"
    );
  }
});

test(
  "a script with a blocked step stops before it sends anything, in both languages",
  { skip: !hasBash && "needs bash" },
  async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "qadaddy-left-out-"));
    try {
      const [bash, ts] = generateBoth(blockedChain());
      const files: [command: string, file: string, script: string][] = [
        ["bash", path.join(dir, "chain.sh"), bash],
        [process.execPath, path.join(dir, "chain.mts"), ts],
      ];
      for (const [command, file, script] of files) {
        writeFileSync(file, script);
        // Port 9 answers nothing: a script that got as far as a request would fail with a connection error.
        const failure = await failureOf(
          run(command, [file], {
            env: { ...process.env, BASE_URL: "http://127.0.0.1:9" },
          })
        );

        assert.ok(failure, "the script fails");
        assert.match(
          stringOf(get(failure, "stderr"), "its errors"),
          /Step 3 \(GET \/things\/\{recorded value\}\) sends a value in its URL path that only the response of step 2 returned/u
        );
        assert.doesNotMatch(
          stringOf(get(failure, "stderr"), "its errors") +
            stringOf(get(failure, "stdout"), "its output"),
          /1\. POST|curl|ECONNREFUSED|fetch failed|Request failed/u
        );
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
);

test("with the blocked step removed the script runs the rest", () => {
  const steps = blockedChain().slice(0, 2);

  for (const script of generateBoth(steps)) {
    assert.doesNotMatch(script, /cannot be replayed/iu);
    assert.match(script, /1\. POST \/projects/u);
  }
});

// ---------- a sign-in that is itself a Server Action ----------

test("when a left-out step set the session cookie, the script asks for QADADDY_COOKIE and the panel note says why", () => {
  const signIn = leftOut({
    ...makeStep({
      method: "POST",
      url: `${API}/sign-in`,
      body: { password: "hunter2" },
    }),
    setCookies: ["sid"],
  });
  const steps = [
    signIn,
    makeStep({
      url: `${API}/things`,
      headers: [{ name: "Cookie", value: "sid=abc" }],
      response: { items: [] },
    }),
  ];

  assert.match(
    cookieNote(steps),
    /^Step 1, which set a cookie, is left out of the script, so the script sends the cookie that the browser had then, as QADADDY_COOKIE\. That cookie runs out: record again from the sign-in page\.$/u
  );
  for (const script of generateBoth(steps)) {
    assert.match(script, /\bQADADDY_COOKIE\b/u);
    assert.doesNotMatch(script, /JAR|jars|QADADDY_PASSWORD|hunter2/u);
  }
  assert.match(
    cookieNote(steps.slice(1)),
    /^No sign-in call was recorded/u,
    "with the step removed it is the usual note"
  );
});

test("a Server Action is kept as a step even when Chrome did not say what kind of request it was", () => {
  const { _resourceType, ...untyped } = entry({
    headers: [{ name: "next-action", value: "abc" }],
    mimeType: "text/x-component",
    text: "0:{}\n",
  });
  const { _resourceType: ignored, ...stylesheet } = entry({
    method: "GET",
    url: `${API}/site.css`,
    mimeType: "text/css",
  });

  assert.deepEqual(
    toSteps([untyped, stylesheet]).map(({ url, leftOut: reason }) => [
      url,
      reason !== null,
    ]),
    [[`${API}/`, true]]
  );
});

test("the line naming a left-out step cannot break out of its comment: a query name with a line break stays encoded", () => {
  const steps = [
    makeStep({ url: `${API}/things` }),
    leftOut(
      makeStep({
        method: "POST",
        url: `${API}/act?a%0Aprocess.exit(7)//=1&b%27%24(id)=2`,
      })
    ),
  ];

  for (const script of generateBoth(steps)) {
    assert.ok(
      script.includes("2. Left out: POST /act?a%0Aprocess.exit(7)%2F%2F=…&b"),
      script
    );
    assert.doesNotMatch(script, /^process\.exit/mu);
  }
});

const sets = (step: Step, names: string[]): Step => ({
  ...step,
  setCookies: names,
});

const cookie = (value: string): NamedValue[] => [{ name: "Cookie", value }];

test("a cookie that only a left-out step set is not in the jar: the script asks for QADADDY_COOKIE even when a sent step set another cookie", () => {
  const steps = [
    sets(makeStep({ url: `${API}/csrf`, response: { ok: true } }), ["csrf"]),
    sets(
      leftOut(
        makeStep({
          method: "POST",
          url: `${API}/sign-in`,
          headers: cookie("csrf=1"),
        })
      ),
      ["sid"]
    ),
    makeStep({
      url: `${API}/things`,
      headers: cookie("csrf=1; sid=abc"),
      response: { items: [] },
    }),
  ];
  // A left-out step that only sets again a cookie a sent step had set (a page fetch that renews the session) changes nothing.
  const renewed = [
    sets(
      makeStep({ method: "POST", url: `${API}/login`, response: { ok: true } }),
      ["sid"]
    ),
    sets(leftOut(makeStep({ url: `${API}/?_rsc=k` })), ["sid"]),
    makeStep({ url: `${API}/things`, headers: cookie("sid=abc") }),
  ];

  assert.match(
    cookieNote(steps),
    /^Step 2, which set a cookie, is left out of the script, so the script sends the cookie that the browser had then, as QADADDY_COOKIE\./u
  );
  for (const script of generateBoth(steps)) {
    assert.match(script, /\bQADADDY_COOKIE\b/u);
    assert.doesNotMatch(script, /JAR|jars/u);
  }
  assert.equal(cookieNote(renewed), "");
  for (const script of generateBoth(renewed)) {
    assert.doesNotMatch(script, /\bQADADDY_COOKIE\b/u);
  }
});

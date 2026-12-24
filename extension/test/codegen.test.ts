// The TypeScript and the bash script as text: what is in them and what is not. What they do is in codegen.e2e.test.ts, and how they
// look, byte for byte, in script-hashes.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";

import { generateBash, generateTypeScript } from "../lib/codegen.ts";
import { correlate } from "../lib/correlate.ts";
import type { Step } from "../lib/types.ts";
import {
  itemAt,
  loadSteps,
  loadWriteSteps,
  makeStep,
  responseId,
  there,
} from "./helpers.ts";

const API = "https://api.test";
const JSON_TYPE = { name: "Content-Type", value: "application/json" };

const generateBoth = (steps: Step[]) => {
  const { links } = correlate(steps);
  return {
    ts: generateTypeScript(steps, links),
    bash: generateBash(steps, links),
  };
};

test("generated scripts contain no recorded id and, by default, no token", () => {
  const steps = loadSteps();
  const recordedIds = steps
    .filter((step) => step.method === "POST")
    .slice(0, 2)
    .map(responseId);

  const { ts, bash } = generateBoth(steps);

  for (const script of [ts, bash]) {
    for (const id of recordedIds) {
      assert.ok(
        !script.includes(id),
        `recorded id ${id} leaked into the script`
      );
    }
    assert.ok(!script.includes("demo-token"));
    assert.ok(
      !/user-agent|referer|sec-ch-ua/iu.test(script),
      "browser noise headers should be dropped"
    );
  }
});

test("an unticked link is left out, so that value stays hard-coded", () => {
  const steps = loadWriteSteps();
  const { links } = correlate(steps);
  const bodyOnly = links.filter((link) => link.where === "body");

  const ts = generateTypeScript(steps, bodyOnly);

  assert.ok(
    ts.includes(`\${BASE_URL}/api/rooms/${responseId(itemAt(steps, 1))}/assets`)
  );
  assert.ok(ts.includes("{ assetId: assets1.data.id }"));
});

test("a non-JSON body is sent as recorded", () => {
  const steps = [
    {
      ...makeStep({ method: "POST", url: `${API}/login` }),
      body: "user=sam&remember=1",
    },
  ];

  const { ts, bash } = generateBoth(steps);

  assert.ok(
    ts.includes(
      `await call("POST", \`\${BASE_URL}/login\`, {}, "user=sam&remember=1");`
    )
  );
  assert.ok(bash.includes(`--data-raw 'user=sam&remember=1'`));
});

test("no steps gives a comment, not a broken script", () => {
  assert.match(generateTypeScript([], []), /^\/\/ No requests to replay/u);
  assert.match(generateBash([], []), /^# No requests to replay/u);
});

// ---------- secrets in JSON bodies and query strings ----------

const REDACTED = "its recorded value was redacted";

test("a secret-named JSON body field becomes an environment variable in both languages", () => {
  const steps = [
    makeStep({
      method: "POST",
      url: `${API}/login`,
      headers: [JSON_TYPE],
      body: { email: "sam@example.com", password: "hunter2 pw" },
    }),
  ];

  const { ts, bash } = generateBoth(steps);

  assert.match(
    ts,
    /^const QADADDY_PASSWORD = process\.env\.QADADDY_PASSWORD \?\? missing\("QADADDY_PASSWORD"\);$/mu
  );
  assert.ok(
    ts.includes(
      `await call("POST", \`\${BASE_URL}/login\`, { "Content-Type": "application/json" }, { email: QADADDY_EMAIL, password: QADADDY_PASSWORD }).catch(refusedSignIn);`
    )
  );
  assert.ok(ts.includes("QADADDY_PASSWORD='...' node chain.mts"));
  assert.ok(
    bash.includes(
      `QADADDY_PASSWORD=\${QADADDY_PASSWORD:?Set QADADDY_PASSWORD (${REDACTED})}`
    )
  );
  assert.ok(
    bash.includes(
      `BODY=$(jq -c --arg v1 "$QADADDY_EMAIL" --arg v2 "$QADADDY_PASSWORD" 'setpath(["email"]; $v1) | setpath(["password"]; $v2)' <<<'{"email":null,"password":null}')`
    )
  );
  for (const script of [ts, bash]) {
    assert.ok(!script.includes("hunter2"), "the password is not in the script");
  }
});

test("a secret-named query parameter becomes a URL-encoded environment variable; _rsc is left alone", () => {
  const steps = [
    makeStep({
      url: `${API}/feed?api_key=k%2F123%3D&page=2&_rsc=gGxD5YEG8D6u3SPq`,
    }),
  ];

  const { ts, bash } = generateBoth(steps);

  assert.match(
    ts,
    /^const QADADDY_API_KEY = process\.env\.QADADDY_API_KEY \?\? missing\("QADADDY_API_KEY"\);$/mu
  );
  assert.ok(
    ts.includes(
      `await call("GET", \`\${BASE_URL}/feed?api_key=\${encodeURIComponent(QADADDY_API_KEY)}&page=2&_rsc=gGxD5YEG8D6u3SPq\`, {});`
    )
  );
  assert.ok(
    ts.includes(
      "// 1. GET /feed?api_key={QADADDY_API_KEY}&page=2&_rsc=gGxD5YEG8D6u3SPq"
    )
  );
  assert.ok(
    bash.includes(
      `QADADDY_API_KEY=\${QADADDY_API_KEY:?Set QADADDY_API_KEY (${REDACTED})}`
    )
  );
  assert.ok(
    bash.includes(
      `R1=$(call -X GET "\${BASE_URL}/feed?api_key=$(urlencode "$QADADDY_API_KEY")&page=2&_rsc=gGxD5YEG8D6u3SPq")`
    )
  );
  assert.ok(
    bash.includes(
      `echo '1. GET /feed?api_key={QADADDY_API_KEY}&page=2&_rsc=gGxD5YEG8D6u3SPq' >&2`
    )
  );
  for (const script of [ts, bash]) {
    assert.ok(
      !script.includes("k%2F123") && !script.includes("k/123"),
      "the key is not in the script"
    );
    assert.doesNotMatch(script, /\bRSC\b/u);
  }
});

test("nested secret fields are found, named after the nearest secret-looking key", () => {
  const body = {
    user: { credentials: { password: "p-1" } },
    tokens: { access: "a-1", refresh: "r-1" },
    items: [{ apiKey: "k-1" }],
  };
  const steps = [makeStep({ method: "POST", url: `${API}/session`, body })];

  const { ts, bash } = generateBoth(steps);

  assert.ok(
    ts.includes(
      "{ user: { credentials: { password: QADADDY_PASSWORD } }, tokens: { access: QADADDY_TOKENS_ACCESS, refresh: QADADDY_TOKENS_REFRESH }, items: [{ apiKey: QADADDY_API_KEY }] }"
    )
  );
  assert.ok(
    bash.includes(
      '--arg v1 "$QADADDY_PASSWORD" --arg v2 "$QADADDY_TOKENS_ACCESS" --arg v3 "$QADADDY_TOKENS_REFRESH" --arg v4 "$QADADDY_API_KEY"'
    )
  );
  assert.ok(
    bash.includes(
      `'setpath(["user","credentials","password"]; $v1) | setpath(["tokens","access"]; $v2) | setpath(["tokens","refresh"]; $v3) | setpath(["items",0,"apiKey"]; $v4)'`
    )
  );
  assert.ok(
    bash.includes(
      `<<<'{"user":{"credentials":{"password":null}},"tokens":{"access":null,"refresh":null},"items":[{"apiKey":null}]}'`
    )
  );
  for (const script of [ts, bash]) {
    assert.doesNotMatch(script, /p-1|a-1|r-1|k-1/u);
  }
});

test("a linked value is never treated as a secret: correlation wins", () => {
  const steps = [
    makeStep({
      method: "POST",
      url: `${API}/session`,
      response: { csrfToken: "tok_9f8e7d6c5b4a" },
    }),
    makeStep({
      method: "POST",
      url: `${API}/orders?token=tok_9f8e7d6c5b4a`,
      body: { csrfToken: "tok_9f8e7d6c5b4a" },
    }),
  ];
  const { links } = correlate(steps);

  const linked: [ts: string, bash: string] = [
    generateTypeScript(steps, links),
    generateBash(steps, links),
  ];
  const unticked = [generateTypeScript(steps, []), generateBash(steps, [])];

  assert.equal(links.length, 2);
  assert.ok(
    linked[0].includes(
      `\`\${BASE_URL}/orders?token=\${encodeURIComponent(session1.csrfToken)}\`, {}, { csrfToken: session1.csrfToken });`
    )
  );
  assert.ok(
    linked[1].includes(
      `"\${BASE_URL}/orders?token=$(urlencode "\${R1_CSRFTOKEN}")"`
    )
  );
  assert.ok(
    linked[1].includes("urlencode() {"),
    "a linked query value alone still gets the helper"
  );
  for (const script of linked) {
    assert.doesNotMatch(script, /redacted|CSRF_TOKEN|\bQADADDY_TOKEN\b/u);
  }
  // With the links unticked the values are ordinary secrets again.
  for (const script of unticked) {
    assert.match(script, /\bQADADDY_CSRF_TOKEN\b/u);
    assert.match(script, /\bQADADDY_TOKEN\b/u);
    assert.ok(!script.includes("tok_9f8e7d6c5b4a"));
  }
});

test("two different secret fields get two variables; one value under one name gets one", () => {
  const steps = [
    makeStep({
      method: "POST",
      url: `${API}/password`,
      body: { currentPassword: "old-pw", newPassword: "new-pw" },
    }),
    makeStep({
      method: "POST",
      url: `${API}/login`,
      body: { password: "new-pw" },
    }),
    makeStep({
      method: "POST",
      url: `${API}/login`,
      body: { password: "new-pw" },
    }),
    makeStep({
      method: "POST",
      url: `${API}/admin/login`,
      body: { password: "admin-pw" },
    }),
  ];

  const { ts, bash } = generateBoth(steps);

  assert.ok(
    ts.includes(
      "{ currentPassword: QADADDY_CURRENT_PASSWORD, newPassword: QADADDY_NEW_PASSWORD }"
    )
  );
  assert.equal(
    there(ts.match(/\{ password: QADADDY_PASSWORD \}/gu), "the bodies").length,
    2,
    "the same value under the same name shares a variable"
  );
  assert.ok(
    ts.includes("{ password: QADADDY_PASSWORD_2 }"),
    "a different value under the same name gets its own variable"
  );
  assert.deepEqual(bash.match(/^[A-Z_0-9]+(?==\$\{[A-Z_0-9]+:\?)/gmu), [
    "QADADDY_CURRENT_PASSWORD",
    "QADADDY_NEW_PASSWORD",
    "QADADDY_PASSWORD",
    "QADADDY_PASSWORD_2",
  ]);
  for (const script of [ts, bash]) {
    assert.doesNotMatch(script, /old-pw|new-pw|admin-pw/u);
  }
});

test("a body secret named like a secret header with another value does not share its variable", () => {
  const steps = [
    makeStep({
      method: "POST",
      url: `${API}/keys`,
      headers: [{ name: "X-Api-Key", value: "k-header" }],
      body: { "x-api-key": "k-body" },
    }),
  ];

  const { ts } = generateBoth(steps);

  assert.ok(
    ts.includes(
      '{ "X-Api-Key": QADADDY_X_API_KEY }, { "x-api-key": QADADDY_X_API_KEY_2 });'
    )
  );
});

test("only non-empty strings are secrets, and a variable never takes a name bash sets itself", () => {
  const steps = [
    makeStep({
      method: "POST",
      url: `${API}/chat?token=`,
      body: {
        max_tokens: 1024,
        rememberPassword: true,
        secret: null,
        password: "",
        pwd: "p-1",
        "2fa_token": "t-1",
      },
    }),
  ];

  const { ts, bash } = generateBoth(steps);

  assert.ok(
    ts.includes(
      `\`\${BASE_URL}/chat?token=\`, {}, { max_tokens: 1024, rememberPassword: true, secret: null, password: "", pwd: QADADDY_SECRET_PWD, "2fa_token": QADADDY_SECRET_2FA_TOKEN }).catch(refusedSignIn);`
    )
  );
  assert.deepEqual(bash.match(/^[A-Z_0-9]+(?==\$\{[A-Z_0-9]+:\?)/gmu), [
    "QADADDY_SECRET_PWD",
    "QADADDY_SECRET_2FA_TOKEN",
  ]);
});

test("scripts without body or query secrets are unchanged: no urlencode helper, full URL in errors", () => {
  const { ts, bash } = generateBoth(loadSteps());

  assert.ok(!bash.includes("urlencode"));
  assert.ok(
    ts.includes(
      `throw new Error(\`\${method} \${url} failed with \${response.status}: \${text}\`);`
    )
  );
});

test("a secret field never takes the name of a variable the bash script uses for a response value", () => {
  const steps = [
    makeStep({
      method: "POST",
      url: `${API}/session`,
      response: { token: "server_token_12345" },
    }),
    makeStep({
      method: "POST",
      url: `${API}/orders`,
      body: {
        token: "server_token_12345",
        r1_token: "my-own-secret",
        r2Secret: "s-2",
      },
    }),
  ];

  const { ts, bash } = generateBoth(steps);

  assert.ok(bash.includes(`R1_TOKEN=$(jq -er '.token' <<<"$R1")`));
  assert.deepEqual(bash.match(/^[A-Z_0-9]+(?==\$\{[A-Z_0-9]+:\?)/gmu), [
    "QADADDY_SECRET_R1_TOKEN",
    "QADADDY_SECRET_R2_SECRET",
  ]);
  assert.ok(
    bash.includes(
      '--arg v1 "$R1_TOKEN" --arg v2 "$QADADDY_SECRET_R1_TOKEN" --arg v3 "$QADADDY_SECRET_R2_SECRET"'
    )
  );
  assert.ok(
    ts.includes(
      "{ token: session1.token, r1_token: QADADDY_SECRET_R1_TOKEN, r2Secret: QADADDY_SECRET_R2_SECRET }"
    )
  );
});

// ---------- no recorded value is code: recorded-values.e2e.test.ts tries every field, these say how it looks ----------

const methodOf = (method: string) =>
  there(
    /^R1=\$\(call -X (?<method>.*) "\$\{BASE_URL\}/mu.exec(
      generateBoth([makeStep({ method, url: `${API}/a` })]).bash
    ),
    "the call"
  )[1];

test("a method of letters stays as it is in the bash script, and one with a sign that means something to bash is quoted", () => {
  assert.deepEqual(
    ["GET", "M-SEARCH", "GET|ID", "GET`ID`", "IT'S", "GET MARKER"].map(
      methodOf
    ),
    ["GET", "M-SEARCH", "'GET|ID'", "'GET`ID`'", "'IT'\\''S'", "'GET MARKER'"]
  );
});

for (const [what, end] of Object.entries({
  "a line end": "\n",
  "a carriage return": "\r",
  "a line separator": "\u2028",
  "a paragraph separator": "\u2029",
})) {
  test(`${what} in a method or in the name of a linked field does not end the comment of a step`, () => {
    const first = makeStep({
      method: "POST",
      url: `${API}/a`,
      response: { [`k${end}leaked()`]: "room-4f9a2c7e11" },
    });
    const method = `GET${end}LEAKED()`;
    const steps = [
      first,
      makeStep({ method, url: `${API}/a/room-4f9a2c7e11` }),
      { ...makeStep({ method, url: `${API}/b` }), leftOut: "a reason" },
    ];

    const { ts } = generateBoth(steps);
    const nothing = generateBoth(steps.slice(2));

    const comments = ts
      .split("\n")
      .filter((line) => /^ {2}\/\/ \d/u.test(line));
    assert.equal(comments.length, 3, "a comment for each step");
    assert.match(itemAt(comments, 1), /^ {2}\/\/ 2\. GET LEAKED\(\) \/a\//u);
    assert.equal(comments[2], "  // 3. Left out: GET LEAKED() /b (a reason)");
    assert.doesNotMatch(comments.join(""), /[\r\u2028\u2029]/u);
    for (const text of [nothing.ts, nothing.bash]) {
      assert.match(
        text,
        /^(?:\/\/|#) .*\n(?:\/\/|#) 1\. Left out: GET LEAKED\(\) \/b \(a reason\)\n$/u
      );
    }
  });
}

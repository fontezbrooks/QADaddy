// A request header whose value an earlier response returned (a CSRF token, a bearer token) is linked
// like an id in the URL or the body: the script reads it from that response when it runs.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  generateBash,
  generateTypeScript,
  howToRun,
  isHardCodedHeader,
} from "../lib/codegen.ts";
import { correlate } from "../lib/correlate.ts";
import type { Step } from "../lib/types.ts";
import { loadSteps, makeStep, itemAt } from "./helpers.ts";

const API = "https://api.test";
const TOKEN = "3c3fed2d0c3e95aea990f8d2c37331dc";
const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiI0MiJ9.c2lnbmF0dXJl";
const JSON_TYPE = { name: "Content-Type", value: "application/json" };

const generateBoth = (
  steps: Step[],
  options?: { redact?: boolean },
  links = correlate(steps).links
) => ({
  ts: generateTypeScript(steps, links, options),
  bash: generateBash(steps, links, options),
});

const csrfChain = (): [Step, Step, Step] => [
  makeStep({ url: `${API}/csrf`, response: { data: { csrfToken: TOKEN } } }),
  makeStep({ url: `${API}/csrf`, response: { data: { csrfToken: TOKEN } } }),
  makeStep({
    method: "POST",
    url: `${API}/things`,
    headers: [JSON_TYPE, { name: "X-CSRF-Token", value: TOKEN }],
    body: { name: "a" },
    response: { id: 1 },
  }),
];

const bearerChain = () => [
  makeStep({
    method: "POST",
    url: `${API}/session`,
    body: { user: "demo" },
    response: { accessToken: JWT },
  }),
  makeStep({
    url: `${API}/things`,
    headers: [{ name: "Authorization", value: `Bearer ${JWT}` }],
    response: { items: [] },
  }),
];

// ---------- correlate.ts ----------

test("a header value is linked to the earliest response that returned it", () => {
  const { links, unlinked } = correlate(csrfChain());

  assert.deepEqual(unlinked, []);
  assert.deepEqual(links, [
    {
      key: "2:header:1",
      toStep: 2,
      where: "header",
      at: 1,
      prefix: "",
      toType: "string",
      value: TOKEN,
      fromStep: 0,
      fromPath: ["data", "csrfToken"],
      fromType: "string",
    },
  ]);
});

test("the token after a scheme word such as Bearer is linked, and the scheme is kept as a prefix", () => {
  const { links, unlinked } = correlate(bearerChain());

  assert.deepEqual(unlinked, []);
  assert.equal(links.length, 1);
  assert.deepEqual(
    { ...links[0], key: undefined },
    {
      key: undefined,
      toStep: 1,
      where: "header",
      at: 0,
      prefix: "Bearer ",
      toType: "string",
      value: JWT,
      fromStep: 0,
      fromPath: ["accessToken"],
      fromType: "string",
    }
  );
});

test("ordinary header values never link, even when an earlier response holds them", () => {
  const steps = [
    makeStep({
      url: `${API}/config`,
      response: {
        type: "application/json",
        version: "1",
        enabled: "true",
        scheme: "Bearer",
        word: "demo-token",
        length: 123_456,
      },
    }),
    makeStep({
      method: "POST",
      url: `${API}/things`,
      body: { name: "a" },
      headers: [
        JSON_TYPE,
        { name: "X-Api-Version", value: "1" },
        { name: "X-Enabled", value: "true" },
        { name: "Authorization", value: "Bearer demo-token" },
        { name: "Content-Length", value: "123456" },
      ],
    }),
  ];

  assert.deepEqual(correlate(steps), { links: [], unlinked: [], blocked: [] });
});

test("a Cookie header is never linked: the jar or QADADDY_COOKIE replays it", () => {
  const steps = [
    makeStep({
      method: "POST",
      url: `${API}/sign-in`,
      body: { user: "demo" },
      response: { token: TOKEN },
    }),
    makeStep({
      url: `${API}/things`,
      headers: [
        { name: "Cookie", value: TOKEN },
        { name: "Cookie", value: `session ${TOKEN}` },
      ],
    }),
  ];

  assert.deepEqual(correlate(steps), { links: [], unlinked: [], blocked: [] });
});

test("an id-like header value no earlier response returned is reported as unlinked", () => {
  const write = itemAt(csrfChain(), 2);

  const { links, unlinked } = correlate([write]);

  assert.deepEqual(links, []);
  assert.deepEqual(
    unlinked.map(({ key, value }) => ({ key, value })),
    [{ key: "0:header:1", value: TOKEN }]
  );
});

test("the bearer-token recording links what it did before: two ids and no header", () => {
  const { links, unlinked } = correlate(loadSteps());

  assert.deepEqual(
    links.map(({ where }) => where),
    ["path", "body"]
  );
  assert.deepEqual(unlinked, []);
});

// ---------- codegen.ts ----------

test("a linked header takes the value from the earlier response in both languages, with no environment variable", () => {
  const { ts, bash } = generateBoth(csrfChain());

  assert.ok(
    ts.includes(
      `const things3 = await call("POST", \`\${BASE_URL}/things\`, { "Content-Type": "application/json", "X-CSRF-Token": csrf1.data.csrfToken }, { name: "a" });`
    )
  );
  assert.ok(
    bash.includes(`R1_DATA_CSRFTOKEN=$(jq -er '.data.csrfToken' <<<"$R1")`)
  );
  assert.ok(bash.includes(`-H "X-CSRF-Token: \${R1_DATA_CSRFTOKEN}" \\`));
  for (const script of [ts, bash]) {
    assert.doesNotMatch(
      script,
      /QADADDY_X_CSRF_TOKEN|missing\(|recorded value was redacted/u
    );
    assert.ok(
      !script.includes(TOKEN),
      "the recorded token is not in the script"
    );
  }
});

test("a linked bearer token keeps its scheme in both languages", () => {
  const { ts, bash } = generateBoth(bearerChain());

  assert.ok(
    ts.includes(
      `const things2 = await call("GET", \`\${BASE_URL}/things\`, { Authorization: \`Bearer \${session1.accessToken}\` });`
    )
  );
  assert.ok(bash.includes(`-H "Authorization: Bearer \${R1_ACCESSTOKEN}"`));
  for (const script of [ts, bash]) {
    assert.doesNotMatch(script, /QADADDY_AUTHORIZATION/u);
    assert.ok(!script.includes(JWT));
  }
});

test("with the link unticked, a secret header is an environment variable again, also with redaction off", () => {
  const redacted = generateBoth(csrfChain(), undefined, []);
  const open = generateBoth(csrfChain(), { redact: false }, []);

  assert.match(
    redacted.ts,
    /^const QADADDY_X_CSRF_TOKEN = process\.env\.QADADDY_X_CSRF_TOKEN \?\? missing\("QADADDY_X_CSRF_TOKEN"\);$/mu
  );
  assert.match(
    redacted.bash,
    /^QADADDY_X_CSRF_TOKEN=\$\{QADADDY_X_CSRF_TOKEN:\?Set QADADDY_X_CSRF_TOKEN \(its recorded value was redacted\)\}$/mu
  );
  assert.ok(redacted.bash.includes('-H "X-CSRF-Token: $QADADDY_X_CSRF_TOKEN"'));
  assert.ok(
    open.ts.includes(
      `const QADADDY_X_CSRF_TOKEN = process.env.QADADDY_X_CSRF_TOKEN ?? "${TOKEN}";`
    )
  );
});

test("a header linked in one step and not in another: the variable is kept for the step that needs it", () => {
  const [first, , write] = csrfChain();
  const steps = [write, first, write];

  const { ts } = generateBoth(steps);

  assert.match(
    ts,
    /^const QADADDY_X_CSRF_TOKEN = process\.env\.QADADDY_X_CSRF_TOKEN \?\? missing/mu
  );
  assert.ok(ts.includes('"X-CSRF-Token": QADADDY_X_CSRF_TOKEN }'));
  assert.ok(ts.includes('"X-CSRF-Token": csrf2.data.csrfToken }'));
});

test("a linked header that is not a secret, or that would otherwise be dropped, is sent from the response too", () => {
  const steps = [
    makeStep({
      method: "POST",
      url: `${API}/uploads`,
      body: { name: "a" },
      response: { uploadId: "upl_8f3a9c2e7b1d", etag: "v17-8f3a9c2e7b1d" },
    }),
    makeStep({
      method: "PUT",
      url: `${API}/parts`,
      headers: [
        { name: "X-Upload-Id", value: "upl_8f3a9c2e7b1d" },
        { name: "If-Match", value: "v17-8f3a9c2e7b1d" },
        { name: "If-None-Match", value: "v17-0000000000aa" },
      ],
    }),
  ];

  const { ts, bash } = generateBoth(steps);

  assert.ok(
    ts.includes(
      '{ "X-Upload-Id": uploads1.uploadId, "If-Match": uploads1.etag }'
    )
  );
  assert.ok(
    bash.includes(
      `-H "X-Upload-Id: \${R1_UPLOADID}" \\\n  -H "If-Match: \${R1_ETAG}"`
    )
  );
  for (const script of [ts, bash]) {
    assert.deepEqual(
      script.match(/If-None-Match.{0,12}/gu),
      ["If-None-Match is not sent"],
      "a line says that it is left out"
    );
  }
});

test("a response that holds the value of a linked secret header is not printed when secrets are redacted", () => {
  const [tokenCall, , write] = csrfChain();
  const chain = [tokenCall, write, tokenCall];
  const reason = "a later step sends a value from it in a secret header";

  const redacted = generateBoth(chain);
  const open = generateBoth(chain, { redact: false });
  const unticked = generateBoth(chain, undefined, []);

  // The last step returns the same token again, so it is hidden as well.
  assert.ok(
    redacted.ts.includes(
      `(results) => console.log(JSON.stringify({ ...results, csrf1: 'Not printed: ${reason}.', csrf3: 'Not printed: ${reason}.' }, null, 2)),`
    )
  );
  assert.ok(
    redacted.bash.endsWith(
      `echo 'The response of step 3 is not printed: ${reason}.' >&2\n`
    )
  );
  for (const { ts, bash } of [open, unticked]) {
    assert.ok(
      ts.includes("(results) => console.log(JSON.stringify(results, null, 2)),")
    );
    assert.ok(bash.endsWith(`printf '%s\\n' "$R3"\n`));
  }
  assert.ok(
    generateBoth(chain.slice(0, 2)).bash.endsWith(`printf '%s\\n' "$R2"\n`),
    "the response of the write is printed"
  );
});

test("a non-secret linked header does not hide the response it came from", () => {
  const steps = [
    makeStep({
      method: "POST",
      url: `${API}/uploads`,
      body: { name: "a" },
      response: { uploadId: "upl_8f3a9c2e7b1d" },
    }),
    makeStep({
      method: "PUT",
      url: `${API}/parts`,
      headers: [{ name: "X-Upload-Id", value: "upl_8f3a9c2e7b1d" }],
    }),
  ];

  assert.ok(
    generateBoth(steps).ts.includes(
      "(results) => console.log(JSON.stringify(results, null, 2)),"
    )
  );
});

// A header is a secret by one word in its name.
for (const name of [
  "X-CSRF",
  "X-Token",
  "X-Api-Key",
  "X-Client-Secret",
  "X-Auth",
]) {
  test(`a header named ${name} is a secret: no script holds its value, and the command has a place for it`, () => {
    const steps = [
      makeStep({
        url: `${API}/things`,
        headers: [{ name, value: "recorded-1" }],
      }),
    ];

    const { ts, bash } = generateBoth(steps);

    assert.deepEqual(
      [ts, bash].map((script) => script.includes("recorded-1")),
      [false, false]
    );
    assert.equal(
      howToRun("bash", steps, [])?.command,
      `QADADDY_${name.toUpperCase().replaceAll("-", "_")}='...' bash chain.sh`
    );
  });
}

for (const name of ["X-Cross-Site", "X-Trace"]) {
  test(`a header named ${name} is no secret: each script holds its value, and the command asks for nothing`, () => {
    const steps = [
      makeStep({
        url: `${API}/things`,
        headers: [{ name, value: "recorded-1" }],
      }),
    ];

    const { ts, bash } = generateBoth(steps);

    assert.deepEqual(
      [ts, bash].map((script) => script.includes("recorded-1")),
      [true, true]
    );
    assert.equal(howToRun("bash", steps, [])?.command, "bash chain.sh");
  });
}

const isHardCoded = (name: string, value = "v17-8f3a9c2e7b1d"): boolean =>
  isHardCodedHeader({ name, value });

test("the panel reports an unlinked header as hard-coded only when the script sends it as recorded", () => {
  assert.equal(isHardCoded("X-Upload-Id", "upload-17"), true);
  assert.equal(
    isHardCoded("X-Upload-Id"),
    false,
    "a long random text is a variable under any name"
  );
  assert.equal(
    isHardCoded("X-CSRF-Token"),
    false,
    "a secret header is a variable"
  );
  assert.equal(isHardCoded("Authorization"), false);
  assert.equal(
    isHardCoded("If-None-Match"),
    false,
    "a header the script leaves out"
  );
});

// Cookies between steps, the Origin header, QADADDY_EMAIL, and what is left out of a chain. Pure: no server.
// The scripts are run for real in cookies.e2e.test.ts and demo/tests/replay.spec.mjs.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  cookieNote,
  generateBash,
  generateTypeScript,
  secretFields,
} from "../lib/codegen.ts";
import { correlate } from "../lib/correlate.ts";
import { entryToStep, toSteps } from "../lib/har.ts";
import type { Cookie, NamedValue, Step } from "../lib/types.ts";
import {
  isSignIn,
  loadDemoEntries,
  loadDemoSteps,
  loadSteps,
  makeStep,
  there,
} from "./helpers.ts";

const API = "https://api.test";
const FILES = "https://files.test";
const JSON_TYPE = { name: "Content-Type", value: "application/json" };
const FORM_TYPE = {
  name: "Content-Type",
  value: "application/x-www-form-urlencoded",
};

const generateBoth = (steps: Step[], options?: { redact?: boolean }) => {
  const { links } = correlate(steps);
  return {
    ts: generateTypeScript(steps, links, options),
    bash: generateBash(steps, links, options),
  };
};
const cookie = (value: string): NamedValue => ({ name: "Cookie", value });
const step = (
  url: string,
  {
    sets = [],
    ...rest
  }: {
    sets?: string[];
    method?: string;
    headers?: NamedValue[];
    body?: unknown;
  } = {}
): Step => ({
  ...makeStep({ url: url.startsWith("http") ? url : `${API}${url}`, ...rest }),
  setCookies: sets,
});
const count = (text: string, piece: string): number =>
  text.split(piece).length - 1;

// ---------- what a HAR entry says about cookies ----------

const entry = ({
  cookies,
  headers = [],
  started = "2026-12-14T18:00:00.000Z",
}: {
  cookies?: Cookie[];
  headers?: NamedValue[];
  started?: string;
}) => ({
  startedDateTime: started,
  request: { method: "POST", url: `${API}/login`, headers: [] },
  response: { status: 200, headers, cookies, content: {} },
});
const setCookie = (value: string): NamedValue => ({
  name: "Set-Cookie",
  value,
});

test("a step keeps the names of the cookies its response set", () => {
  const fromCookies = entryToStep(
    entry({
      cookies: [
        { name: "sid", value: "abc" },
        { name: "theme", value: "dark", expires: "2027-01-01T00:00:00.000Z" },
      ],
    })
  );
  const fromHeaders = entryToStep(
    entry({
      headers: [
        setCookie("sid=abc; Path=/; HttpOnly\ntheme=dark; Max-Age=600"),
        setCookie("lang=en"),
      ],
    })
  );

  assert.deepEqual(fromCookies.setCookies, ["sid", "theme"]);
  assert.deepEqual(fromHeaders.setCookies, ["sid", "theme", "lang"]);
  assert.deepEqual(entryToStep(entry({})).setCookies, []);
});

test("a cookie the response deletes does not count as set", () => {
  const deleted = [
    { name: "empty", value: "" },
    { name: "past", value: "x", expires: "2026-12-14T17:59:59.000Z" },
    { name: "epoch", value: "x", expires: "1970-01-01T00:00:00.000Z" },
  ];

  assert.deepEqual(entryToStep(entry({ cookies: deleted })).setCookies, []);
  assert.deepEqual(
    entryToStep(
      entry({
        headers: [
          setCookie("a=; Path=/"),
          setCookie("b=x; Max-Age=0"),
          setCookie("c=x; max-age=-1"),
          setCookie("d=x; Expires=Thu, 01 Jan 1970 00:00:00 GMT"),
        ],
      })
    ).setCookies,
    []
  );
});

// ---------- ?_rsc= page fetches ----------

test("Next.js ?_rsc= page fetches are steps the scripts leave out, with their keys", () => {
  const recorded = loadDemoEntries().filter(({ request }) =>
    new URL(request.url).searchParams.has("_rsc")
  );
  const steps = loadDemoSteps();
  const pageFetches = steps.filter(({ leftOut }) => leftOut);

  assert.equal(recorded.length, 2, "the fixture holds two of them");
  assert.equal(steps.length, 14);
  assert.deepEqual(
    pageFetches.map(({ url }) => url),
    recorded.map(({ request }) => request.url)
  );
  for (const script of Object.values(generateBoth(steps))) {
    assert.equal(
      count(script, "Left out: GET /?_rsc=… (Next.js page fetch"),
      4,
      "each is named in a comment and at run time"
    );
    for (const { url } of pageFetches) {
      assert.ok(
        !script.includes(String(new URL(url).searchParams.get("_rsc"))),
        "its key is not in the script"
      );
    }
    assert.ok(script.includes("replays 12 recorded requests"));
  }
});

test("a JSON API that happens to take an _rsc parameter is kept", () => {
  const api = {
    _resourceType: "fetch",
    request: { method: "GET", url: `${API}/feed?_rsc=abc`, headers: [] },
    response: {
      status: 200,
      content: { mimeType: "application/json", text: "{}" },
    },
  };
  const byHeader = {
    ...api,
    request: { ...api.request, headers: [{ name: "rsc", value: "1" }] },
  };
  const byType = {
    ...api,
    response: { status: 200, content: { mimeType: "text/x-component" } },
  };

  assert.deepEqual(
    toSteps([api, byHeader, byType]).map(({ leftOut }) => leftOut === null),
    [true, false, false]
  );
});

// ---------- the cookie jar ----------

test("a chain that starts with a sign-in uses a cookie jar and never asks for QADADDY_COOKIE", () => {
  const steps = loadDemoSteps();

  for (const redact of [true, false]) {
    const { ts, bash } = generateBoth(steps, { redact });

    for (const script of [ts, bash]) {
      assert.doesNotMatch(script, /\bQADADDY_COOKIE\b/u);
      assert.doesNotMatch(script, /session_token/u);
      assert.doesNotMatch(script, /Cookie: \$|Cookie: QADADDY_COOKIE/u);
    }
    assert.ok(
      bash.includes(
        `JAR_DIR=$(mktemp -d)\ntrap 'rm -rf "$JAR_DIR"' EXIT\nJAR="$JAR_DIR/1"\n`
      )
    );
    assert.equal(
      count(bash, '-b "$JAR" -c "$JAR"'),
      steps.filter(({ leftOut }) => !leftOut).length,
      "every step that is sent reads and writes the jar"
    );
    assert.ok(
      bash.includes(
        `R1=$(sign_in -X POST "\${BASE_URL}/api/auth/sign-in/email" \\\n  -b "$JAR" -c "$JAR" \\\n  -H 'Content-Type: application/json' \\\n  -H "Origin: \${BASE_URL}" \\\n  --data-raw "$BODY")`
      )
    );
    assert.ok(
      ts.includes(
        "const jars = new Map<string, Map<string, Cookie>>([BASE_URL].map((base) => [new URL(base).origin, new Map()]));"
      )
    );
    assert.ok(ts.includes("response.headers.getSetCookie()"));
  }
});

test("a chain with no cookie in it gets no jar: the old fixture is generated as before", () => {
  const { ts, bash } = generateBoth(loadSteps());

  for (const script of [ts, bash]) {
    assert.doesNotMatch(
      script,
      /JAR|jars|mktemp|trap|Origin|Cookie|QADADDY_EMAIL/u
    );
  }
});

test("with no sign-in recorded, QADADDY_COOKIE is sent on every step to that origin, also one recorded without it", () => {
  const steps = loadDemoSteps().filter((candidate) => !isSignIn(candidate));
  const recordedWithout = steps.filter(
    ({ headers, leftOut }) =>
      !leftOut && !headers.some(({ name }) => name === "Cookie")
  ).length;

  const { ts, bash } = generateBoth(steps);

  assert.equal(
    recordedWithout,
    2,
    "the first two list fetches were recorded with provisional headers"
  );
  const sent = steps.filter(({ leftOut }) => !leftOut).length;
  assert.equal(count(bash, '-H "Cookie: $QADADDY_COOKIE"'), sent);
  assert.equal(count(ts, "Cookie: QADADDY_COOKIE"), sent);
  assert.ok(
    bash.includes(
      `QADADDY_COOKIE=\${QADADDY_COOKIE:?Set QADADDY_COOKIE (its recorded value was redacted)}`
    )
  );
  for (const script of [ts, bash]) {
    assert.doesNotMatch(script, /JAR|jars/u);
  }
});

test("a session that existed before recording needs QADADDY_COOKIE even when responses set that cookie again", () => {
  const steps = [
    step("/me", {
      headers: [cookie("_ga=GA1.2; sid=old-session")],
      sets: ["sid"],
    }),
    step("/items", { headers: [cookie("sid=old-session")], sets: ["sid"] }),
  ];

  const { ts, bash } = generateBoth(steps);

  assert.equal(count(bash, '-H "Cookie: $QADADDY_COOKIE"'), 2);
  for (const script of [ts, bash]) {
    assert.doesNotMatch(script, /JAR|jars|old-session/u);
  }
  assert.match(cookieNote(steps), /QADADDY_COOKIE/u);
});

test("a cookie the page already had, which no response sets, does not stop the jar", () => {
  const steps = [
    step("/login", {
      method: "POST",
      headers: [cookie("_ga=GA1.2.3")],
      sets: ["sid"],
    }),
    step("/items", { headers: [cookie("_ga=GA1.2.3; sid=abc")] }),
  ];

  const { ts, bash } = generateBoth(steps);

  assert.equal(count(bash, '-b "$JAR" -c "$JAR"'), 2);
  for (const script of [ts, bash]) {
    assert.doesNotMatch(script, /QADADDY_COOKIE|_ga|GA1/u);
  }
  assert.equal(cookieNote(steps), "");
});

test("a chain that only signs out keeps QADADDY_COOKIE: deleting a cookie is not a sign-in", () => {
  const steps = [
    step("/items", { headers: [cookie("sid=abc")] }),
    step("/logout", { method: "POST", headers: [cookie("sid=abc")], sets: [] }),
  ];

  assert.match(generateBoth(steps).bash, /-H "Cookie: \$QADADDY_COOKIE"/u);
});

test("each origin has its own jar or its own QADADDY_COOKIE variable: a cookie never goes to another origin", () => {
  const steps = [
    step("/login", { method: "POST", sets: ["sid"] }),
    step(`${FILES}/a`, { headers: [cookie("files=one")] }),
    step("/items", { headers: [cookie("sid=abc")] }),
    step(`${FILES}/b`),
    step("https://cdn.test/c"),
  ];

  const { ts, bash } = generateBoth(steps, { redact: false });

  assert.ok(
    bash.includes(
      `R1=$(sign_in -X POST "\${BASE_URL}/login" \\\n  -b "$JAR" -c "$JAR")`
    )
  );
  assert.ok(
    bash.includes(
      `R2=$(call -X GET "\${BASE_URL_2}/a" \\\n  -H "Cookie: $QADADDY_COOKIE_2")`
    )
  );
  assert.ok(
    bash.includes(
      `R3=$(call -X GET "\${BASE_URL}/items" \\\n  -b "$JAR" -c "$JAR")`
    )
  );
  assert.ok(
    bash.includes(
      `R4=$(call -X GET "\${BASE_URL_2}/b" \\\n  -H "Cookie: $QADADDY_COOKIE_2")`
    )
  );
  assert.ok(bash.includes(`R5=$(call -X GET "\${BASE_URL_3}/c")`));
  assert.ok(
    bash.includes(`QADADDY_COOKIE_2=\${QADADDY_COOKIE_2:-'files=one'}`)
  );
  assert.ok(
    ts.includes(
      'const QADADDY_COOKIE_2 = process.env.QADADDY_COOKIE_2 ?? "files=one";'
    )
  );
  assert.ok(ts.includes("([BASE_URL].map("));
  assert.ok(
    ts.includes(
      `await call("GET", \`\${BASE_URL_2}/b\`, { Cookie: QADADDY_COOKIE_2 });`
    )
  );
  for (const script of [ts, bash]) {
    assert.doesNotMatch(script, /sid=abc|\bQADADDY_COOKIE\b(?!_2)/u);
  }
});

test("two origins that both set cookies get two jars", () => {
  const steps = [
    step("/login", { method: "POST", sets: ["sid"] }),
    step(`${FILES}/login`, { method: "POST", sets: ["fid"] }),
  ];

  const { ts, bash } = generateBoth(steps);

  assert.ok(bash.includes('JAR="$JAR_DIR/1"\nJAR_2="$JAR_DIR/2"\n'));
  assert.ok(
    bash.includes(`"\${BASE_URL_2}/login" \\\n  -b "$JAR_2" -c "$JAR_2")`)
  );
  assert.ok(ts.includes("([BASE_URL, BASE_URL_2].map("));
});

test("QADADDY_COOKIE keeps its place and name for one origin, as before", () => {
  const steps = [
    step("/a", {
      headers: [{ name: "X-Api-Key", value: "k" }, cookie("sid=abc")],
    }),
    step("/b", { headers: [cookie("sid=abc"), JSON_TYPE] }),
  ];

  const { bash } = generateBoth(steps);

  assert.ok(
    bash.includes(
      `QADADDY_X_API_KEY=\${QADADDY_X_API_KEY:?Set QADADDY_X_API_KEY (its recorded value was redacted)}\nQADADDY_COOKIE=\${QADADDY_COOKIE:?Set QADADDY_COOKIE (its recorded value was redacted)}\n`
    )
  );
  assert.ok(
    bash.includes(
      `R1=$(call -X GET "\${BASE_URL}/a" \\\n  -H "X-Api-Key: $QADADDY_X_API_KEY" \\\n  -H "Cookie: $QADADDY_COOKIE")`
    )
  );
  assert.ok(
    bash.includes(
      `R2=$(call -X GET "\${BASE_URL}/b" \\\n  -H "Cookie: $QADADDY_COOKIE" \\\n  -H 'Content-Type: application/json')`
    )
  );
});

// ---------- the panel note ----------

test("the panel note appears only when the script will need QADADDY_COOKIE", () => {
  assert.equal(cookieNote(loadDemoSteps()), "");
  assert.equal(cookieNote(loadSteps()), "");
  assert.equal(cookieNote([]), "");
  assert.match(
    cookieNote(loadDemoSteps().filter((candidate) => !isSignIn(candidate))),
    /No sign-in call was recorded.*sends the session cookie that the browser had, as QADADDY_COOKIE\. That cookie runs out: record again from the sign-in page\.$/u
  );
});

// ---------- Origin ----------

const origin = (value: string): NamedValue => ({ name: "Origin", value });

test("Origin is sent on a step recorded with one, as the base URL it was recorded for", () => {
  const steps = [
    step("/a", { method: "POST", headers: [origin(API)] }),
    step("/b"),
    step(`${FILES}/c`, { method: "POST", headers: [origin(API), JSON_TYPE] }),
    step(`${FILES}/d`, {
      method: "POST",
      headers: [origin("https://app.test")],
    }),
  ];

  const { ts, bash } = generateBoth(steps);

  assert.ok(
    ts.includes(`await call("POST", \`\${BASE_URL}/a\`, { Origin: BASE_URL });`)
  );
  assert.ok(ts.includes(`await call("GET", \`\${BASE_URL}/b\`, {});`));
  assert.ok(
    ts.includes(
      `await call("POST", \`\${BASE_URL_2}/c\`, { Origin: BASE_URL, "Content-Type": "application/json" });`
    )
  );
  assert.ok(
    ts.includes(
      `await call("POST", \`\${BASE_URL_2}/d\`, { Origin: BASE_URL_3 });`
    )
  );
  assert.match(
    ts,
    /^const BASE_URL_3 = process\.env\.BASE_URL_3 \?\? "https:\/\/app\.test";$/mu,
    "a page that was sent no call gets a variable too"
  );
  assert.ok(
    bash.includes(
      `R1=$(call -X POST "\${BASE_URL}/a" \\\n  -H "Origin: \${BASE_URL}")`
    )
  );
  assert.ok(
    bash.includes(
      `R4=$(call -X POST "\${BASE_URL_2}/d" \\\n  -H "Origin: \${BASE_URL_3}")`
    )
  );
});

// ---------- QADADDY_EMAIL ----------

test("the address of a sign-in is an optional QADADDY_EMAIL variable with the recorded address as its default", () => {
  const steps = [
    step("/login", {
      method: "POST",
      headers: [JSON_TYPE],
      body: { email: "sam@example.com", password: "hunter2" },
    }),
    {
      ...step("/form-login", { method: "POST", headers: [FORM_TYPE] }),
      body: "user%5Bemail%5D=sam%40example.com&user%5Bpassword%5D=hunter2",
    },
  ];

  for (const redact of [true, false]) {
    const { ts, bash } = generateBoth(steps, { redact });

    assert.ok(
      bash.includes(
        `QADADDY_EMAIL=\${QADADDY_EMAIL:-'sam@example.com'}\nQADADDY_PASSWORD=\${QADADDY_PASSWORD:`
      )
    );
    assert.ok(
      ts.includes(
        'const QADADDY_EMAIL = process.env.QADADDY_EMAIL ?? "sam@example.com";'
      )
    );
    assert.ok(
      ts.includes("{ email: QADADDY_EMAIL, password: QADADDY_PASSWORD }")
    );
    assert.ok(
      ts.includes(
        `\`user%5Bemail%5D=\${encodeURIComponent(QADADDY_EMAIL)}&user%5Bpassword%5D=\${encodeURIComponent(QADADDY_PASSWORD)}\``
      )
    );
    assert.ok(
      bash.includes(
        `BODY=$(jq -c --arg v1 "$QADADDY_EMAIL" --arg v2 "$QADADDY_PASSWORD" 'setpath(["email"]; $v1) | setpath(["password"]; $v2)' <<<'{"email":null,"password":null}')`
      )
    );
    assert.ok(
      bash.includes(
        `--data-raw "user%5Bemail%5D=$(urlencode "\${QADADDY_EMAIL}")&user%5Bpassword%5D=$(urlencode "\${QADADDY_PASSWORD}")"`
      )
    );
    assert.equal(
      count(`${ts}${bash}`, "sam@example.com"),
      2,
      "the address is only in the two defaults"
    );
  }
  assert.ok(
    generateBoth(steps).ts.includes(
      "on Node 23: 23.6 or newer):  QADADDY_PASSWORD='...' node chain.mts"
    ),
    "only what must be set is in the usage line"
  );
});

test("an address is left alone in a step that sends no password, and a second address gets QADADDY_EMAIL_2", () => {
  const steps = [
    step("/invite", {
      method: "POST",
      body: { email: "guest@example.com", emailToken: "x" },
    }),
    step("/login", {
      method: "POST",
      body: {
        Email: "a@example.com",
        passwd: "one",
        profile: { emailAddress: "a@example.com", mailbox: "m" },
      },
    }),
    step("/login", {
      method: "POST",
      body: { "e-mail": "b@example.com", password: "two", email: "" },
    }),
  ];

  const fields = secretFields(steps, []).map(
    ({ name, value, optional = false }) => [name, value, optional]
  );
  const { ts } = generateBoth(steps);

  assert.deepEqual(fields, [
    ["QADADDY_EMAIL_TOKEN", "x", false],
    ["QADADDY_EMAIL", "a@example.com", true],
    ["QADADDY_PASSWD", "one", false],
    ["QADADDY_EMAIL", "a@example.com", true],
    ["QADADDY_EMAIL", "b@example.com", true],
    ["QADADDY_PASSWORD", "two", false],
  ]);
  assert.ok(
    ts.includes(
      '{ email: "guest@example.com", emailToken: QADADDY_EMAIL_TOKEN }'
    )
  );
  assert.ok(
    ts.includes(
      'const QADADDY_EMAIL_2 = process.env.QADADDY_EMAIL_2 ?? "b@example.com";'
    )
  );
});

// ---------- the sign-in response ----------

test("the response of a step that set a cookie is never printed", () => {
  const steps = loadDemoSteps();
  const signInOnly = steps.filter(isSignIn);

  const { ts, bash } = generateBoth(steps);
  const alone = generateBoth(signInOnly);

  assert.ok(
    ts.includes(
      `(results) => console.log(JSON.stringify({ ...results, email1: 'Not printed: it can hold a session token.' }, null, 2)),`
    )
  );
  assert.ok(
    bash.endsWith(`printf '%s\\n' "$R14"\n`),
    "the last step set no cookie, so it is printed"
  );
  assert.doesNotMatch(alone.bash, /printf '%s\\n' "\$R1"/u);
  assert.ok(
    alone.bash.endsWith(
      `echo 'The response of step 1 is not printed: it can hold a session token.' >&2\n`
    )
  );
});

// ---------- names ----------

test("no recorded field can take the name of the jar, a base URL or QADADDY_EMAIL", () => {
  const steps = [
    step("/login", {
      method: "POST",
      sets: ["sid"],
      body: {
        email: "a@example.com",
        password: "x",
        token: { jar: "j1", jar_dir: "j2", email: "e" },
        secret: { base_url: "b" },
      },
    }),
  ];

  const { bash } = generateBoth(steps);
  const assigned = [...bash.matchAll(/^(?<name>[A-Z][A-Z0-9_]*)=/gmu)].map(
    ([, name]) => there(name, "the name of a variable")
  );

  assert.equal(
    new Set(assigned).size,
    assigned.length,
    `a variable is assigned twice: ${assigned}`
  );
  assert.deepEqual(
    assigned.filter((name) =>
      /^(?:JAR|JAR_DIR|BASE_URL|QADADDY_EMAIL)$/u.test(name)
    ),
    ["BASE_URL", "QADADDY_EMAIL", "JAR_DIR", "JAR"]
  );
});

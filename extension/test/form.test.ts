// Secrets in application/x-www-form-urlencoded and multipart/form-data bodies.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  generateBash,
  generateTypeScript,
  secretFields,
} from "../lib/codegen.ts";
import { correlate, formFields } from "../lib/correlate.ts";
import { entryToStep } from "../lib/har.ts";
import type { NamedValue, Step } from "../lib/types.ts";
import { makeStep } from "./helpers.ts";

const API = "https://api.test";
const FORM = "application/x-www-form-urlencoded";
const REDACTED = "its recorded value was redacted";
const BOUNDARY = "----WebKitFormBoundaryNrp7LWDDNDLuz8GN";

const formStep = (
  body: string,
  {
    type = FORM,
    path = "/login",
    response = null,
  }: { type?: string; path?: string; response?: unknown } = {}
): Step => ({
  ...makeStep({
    method: "POST",
    url: `${API}${path}`,
    headers: [{ name: "Content-Type", value: type }],
    response,
  }),
  body,
});

const generateBoth = (steps: Step[], options?: { redact?: boolean }) => {
  const { links } = correlate(steps);
  return {
    ts: generateTypeScript(steps, links, options),
    bash: generateBash(steps, links, options),
  };
};

const variables = (steps: Step[]) =>
  secretFields(steps, correlate(steps).links).map(({ name, value }) => [
    name,
    value,
  ]);

// What Chrome records for a FormData body: one part per field, CRLF line ends.
const multipart = (fields: [disposition: string, value: string][]): string =>
  `${fields.map(([disposition, value]) => `--${BOUNDARY}\r\nContent-Disposition: form-data; ${disposition}\r\n\r\n${value}\r\n`).join("")}--${BOUNDARY}--\r\n`;

test("a secret-named form field becomes a URL-encoded environment variable in both languages", () => {
  const steps = [
    formStep(
      "grant_type=password&username=sam%40example.com&password=hunter2+pw&scope=read"
    ),
  ];

  const { ts, bash } = generateBoth(steps);

  assert.match(
    ts,
    /^const QADADDY_PASSWORD = process\.env\.QADADDY_PASSWORD \?\? missing\("QADADDY_PASSWORD"\);$/mu
  );
  assert.ok(
    ts.includes(
      `await call("POST", \`\${BASE_URL}/login\`, { "Content-Type": "${FORM}" }, \`grant_type=password&username=sam%40example.com&password=\${encodeURIComponent(QADADDY_PASSWORD)}&scope=read\`).catch(refusedSignIn);`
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
      `--data-raw "grant_type=password&username=sam%40example.com&password=$(urlencode "\${QADADDY_PASSWORD}")&scope=read")`
    )
  );
  assert.ok(bash.includes("urlencode() {"));
  for (const script of [ts, bash]) {
    assert.ok(!script.includes("hunter2"), "the password is not in the script");
  }
});

test("a content type with a charset, in any case, is still a form", () => {
  for (const type of [
    `${FORM}; charset=UTF-8`,
    `${FORM};charset=UTF-8`,
    "Application/X-WWW-Form-Urlencoded ; charset=utf-8",
  ]) {
    const { ts, bash } = generateBoth([formStep("password=hunter2", { type })]);

    for (const script of [ts, bash]) {
      assert.ok(
        !script.includes("hunter2"),
        `${type}: the password is not in the script`
      );
    }
  }
});

test("redact: false keeps the decoded form secret as the default value", () => {
  const steps = [formStep("user=sam&password=p+w%2Bd%26x%3Dy%25%C3%A9%22%27")];

  const { ts, bash } = generateBoth(steps, { redact: false });

  assert.ok(
    ts.includes(
      `const QADADDY_PASSWORD = process.env.QADADDY_PASSWORD ?? ${JSON.stringify(`p w+d&x=y%é"'`)};`
    )
  );
  assert.ok(
    bash.includes(`QADADDY_PASSWORD=\${QADADDY_PASSWORD:-'p w+d&x=y%é"'\\'''}`)
  );
  for (const script of [ts, bash]) {
    assert.doesNotMatch(script, /redacted/u);
  }
});

test("a malformed percent sequence is decoded the way a form parser reads it", () => {
  const steps = [formStep("password=p%41%&token=%zz+%C3%A9&secret=%E9")];

  assert.deepEqual(variables(steps), [
    ["QADADDY_PASSWORD", "pA%"],
    ["QADADDY_TOKEN", "%zz é"],
    ["QADADDY_SECRET", "\uFFFD"],
  ]);
  assert.ok(
    generateBoth(steps, { redact: false }).ts.includes(
      'const QADADDY_PASSWORD = process.env.QADADDY_PASSWORD ?? "pA%";'
    )
  );
});

test("repeated and empty form fields: one variable per value, empty ones stay as recorded", () => {
  const steps = [
    formStep(
      "password=first&token=&password=second&flag&password=first&secret"
    ),
  ];

  const { ts, bash } = generateBoth(steps);

  assert.deepEqual(variables(steps), [
    ["QADADDY_PASSWORD", "first"],
    ["QADADDY_PASSWORD", "second"],
    ["QADADDY_PASSWORD", "first"],
  ]);
  assert.ok(
    ts.includes(
      `\`password=\${encodeURIComponent(QADADDY_PASSWORD)}&token=&password=\${encodeURIComponent(QADADDY_PASSWORD_2)}&flag&password=\${encodeURIComponent(QADADDY_PASSWORD)}&secret\``
    )
  );
  assert.ok(
    bash.includes(
      `--data-raw "password=$(urlencode "\${QADADDY_PASSWORD}")&token=&password=$(urlencode "\${QADADDY_PASSWORD_2}")&flag&password=$(urlencode "\${QADADDY_PASSWORD}")&secret"`
    )
  );
  for (const script of [ts, bash]) {
    assert.doesNotMatch(
      script,
      /first|second|\bQADADDY_TOKEN\b|\bQADADDY_SECRET\b/u
    );
  }
});

test("bracketed form names are named after the nearest secret-looking key", () => {
  const steps = [
    formStep(
      "user%5Bemail%5D=sam%40example.com&user%5Bpassword%5D=one&user[password_confirmation]=two&pwd=three&tokens%5B%5D=four"
    ),
  ];

  const { ts, bash } = generateBoth(steps);

  assert.deepEqual(variables(steps), [
    ["QADADDY_EMAIL", "sam@example.com"],
    ["QADADDY_PASSWORD", "one"],
    ["QADADDY_PASSWORD_CONFIRMATION", "two"],
    ["QADADDY_SECRET_PWD", "three"],
    ["QADADDY_TOKENS", "four"],
  ]);
  assert.ok(
    ts.includes(
      `\`user%5Bemail%5D=\${encodeURIComponent(QADADDY_EMAIL)}&user%5Bpassword%5D=\${encodeURIComponent(QADADDY_PASSWORD)}&user[password_confirmation]=\${encodeURIComponent(QADADDY_PASSWORD_CONFIRMATION)}&pwd=\${encodeURIComponent(QADADDY_SECRET_PWD)}&tokens%5B%5D=\${encodeURIComponent(QADADDY_TOKENS)}\``
    )
  );
  for (const script of [ts, bash]) {
    assert.doesNotMatch(script, /[=]one|=two|=three|=four/u);
  }
});

test("a form secret shares the variable of a JSON or query secret with the same name and value, and not otherwise", () => {
  const steps = [
    makeStep({
      method: "POST",
      url: `${API}/a?token=same-value`,
      body: { password: "json-pw" },
    }),
    formStep("token=same-value&password=form-pw"),
  ];

  assert.deepEqual(variables(steps), [
    ["QADADDY_TOKEN", "same-value"],
    ["QADADDY_PASSWORD", "json-pw"],
    ["QADADDY_TOKEN", "same-value"],
    ["QADADDY_PASSWORD", "form-pw"],
  ]);
  assert.ok(
    generateBoth(steps).bash.includes(
      `--data-raw "token=$(urlencode "\${QADADDY_TOKEN}")&password=$(urlencode "\${QADADDY_PASSWORD_2}")"`
    )
  );
});

test("a linked form value is never treated as a secret: correlation wins", () => {
  const steps = [
    formStep("grant_type=password&password=hunter2", {
      path: "/token",
      response: { refresh_token: "rt_9f8e7d6c5b4a" },
    }),
    formStep("grant_type=refresh_token&refresh_token=rt_9f8e7d6c5b4a", {
      path: "/token",
    }),
  ];
  const { links } = correlate(steps);

  const linked: [ts: string, bash: string] = [
    generateTypeScript(steps, links),
    generateBash(steps, links),
  ];
  const unticked = [generateTypeScript(steps, []), generateBash(steps, [])];

  assert.deepEqual(
    links.map(({ toStep, where, at, fromStep, fromPath }) => ({
      toStep,
      where,
      at,
      fromStep,
      fromPath,
    })),
    [
      {
        toStep: 1,
        where: "form",
        at: 1,
        fromStep: 0,
        fromPath: ["refresh_token"],
      },
    ]
  );
  // The value the replay gets back may hold "+" or "&", so it is percent-encoded like a secret.
  assert.ok(
    linked[0].includes(
      `\`grant_type=refresh_token&refresh_token=\${encodeURIComponent(token1.refresh_token)}\``
    )
  );
  assert.ok(
    linked[1].includes(
      `--data-raw "grant_type=refresh_token&refresh_token=$(urlencode "\${R1_REFRESH_TOKEN}")"`
    )
  );
  assert.ok(
    linked[1].includes("urlencode() {"),
    "a form with a link and no secret still gets the helper"
  );
  assert.ok(
    linked[1].includes(`R1_REFRESH_TOKEN=$(jq -er '.refresh_token' <<<"$R1")`)
  );
  for (const script of linked) {
    assert.doesNotMatch(script, /\bQADADDY_REFRESH_TOKEN\b|rt_9f8e7d6c5b4a/u);
  }
  // With the link unticked the value is an ordinary secret again.
  for (const script of unticked) {
    assert.match(script, /\bQADADDY_REFRESH_TOKEN\b/u);
    assert.ok(!script.includes("rt_9f8e7d6c5b4a"));
  }
});

test("an id-like form value no earlier response returned is reported as unlinked", () => {
  const { links, unlinked } = correlate([
    formStep("order=ord_1a2b3c4d5e6f&note=hello"),
  ]);

  assert.deepEqual(links, []);
  assert.deepEqual(
    unlinked.map(({ where, at, value }) => ({ where, at, value })),
    [{ where: "form", at: 0, value: "ord_1a2b3c4d5e6f" }]
  );
});

test("a form without secrets or links is generated exactly as before", () => {
  const body = `user=sam&remember=1&note=two+words%21&quote=%22'$x\``;
  const steps = [formStep(body, { type: `${FORM}; charset=UTF-8` })];

  const { ts, bash } = generateBoth(steps);

  assert.ok(
    ts.includes(
      `await call("POST", \`\${BASE_URL}/login\`, { "Content-Type": "${FORM}; charset=UTF-8" }, ${JSON.stringify(body)});`
    )
  );
  assert.ok(
    bash.includes(
      `--data-raw 'user=sam&remember=1&note=two+words%21&quote=%22'\\''$x\`')`
    )
  );
  for (const script of [ts, bash]) {
    assert.doesNotMatch(script, /urlencode\(|redacted|encodeURIComponent/u);
  }
});

test("a body that only looks like a form is left alone when the content type says otherwise", () => {
  for (const type of ["text/plain", "application/json"]) {
    const { ts, bash } = generateBoth([formStep("password=hunter2", { type })]);

    assert.ok(ts.includes('"password=hunter2"'));
    assert.ok(bash.includes(`--data-raw 'password=hunter2'`));
  }
});

test("awkward text around a form secret survives in both languages", () => {
  const steps = [formStep(`note=%22a%22+$x+\`y\`+\${z}+\\&password=hunter2`)];

  const { ts, bash } = generateBoth(steps);

  assert.ok(
    ts.includes(
      `\`note=%22a%22+$x+\\\`y\\\`+\\\${z}+\\\\&password=\${encodeURIComponent(QADADDY_PASSWORD)}\``
    )
  );
  assert.ok(
    bash.includes(
      `--data-raw "note=%22a%22+\\$x+\\\`y\\\`+\\\${z}+\\\\&password=$(urlencode "\${QADADDY_PASSWORD}")"`
    )
  );
});

// ---------- how HAR entries hold a form body ----------

const entry = (postData: {
  mimeType: string;
  text?: string;
  params?: Partial<NamedValue>[];
}) => ({
  request: {
    method: "POST",
    url: `${API}/login`,
    headers: [{ name: "Content-Type", value: postData.mimeType }],
    postData,
  },
  response: { status: 200, content: {} },
});

test("a form body recorded by Chrome with text and params is redacted once, from the text", () => {
  const step = entryToStep(
    entry({
      mimeType: `${FORM};charset=UTF-8`,
      text: "grant_type=password&user%5Bpassword%5D=p+w%2Bd&empty=",
      params: [
        { name: "grant_type", value: "password" },
        { name: "user%5Bpassword%5D", value: "p+w%2Bd" },
        { name: "empty", value: "" },
      ],
    })
  );

  assert.equal(
    step.body,
    "grant_type=password&user%5Bpassword%5D=p+w%2Bd&empty="
  );
  assert.deepEqual(variables([step]), [["QADADDY_PASSWORD", "p w+d"]]);
  assert.ok(
    generateBash([step], []).includes(
      `--data-raw "grant_type=password&user%5Bpassword%5D=$(urlencode "\${QADADDY_PASSWORD}")&empty="`
    )
  );
});

test("a form body held only in postData.params is rebuilt, and its secret redacted", () => {
  const step = entryToStep(
    entry({
      mimeType: FORM,
      params: [
        { name: "user", value: "sam smith" },
        { name: "password", value: "p w+d&x=y" },
        { name: "flag" },
      ],
    })
  );

  const { ts, bash } = generateBoth([step]);

  assert.equal(step.body, "user=sam+smith&password=p+w%2Bd%26x%3Dy&flag=");
  assert.deepEqual(variables([step]), [["QADADDY_PASSWORD", "p w+d&x=y"]]);
  assert.ok(
    ts.includes(
      `\`user=sam+smith&password=\${encodeURIComponent(QADADDY_PASSWORD)}&flag=\``
    )
  );
  for (const script of [ts, bash]) {
    assert.doesNotMatch(script, /p\+w|p w/u);
  }
});

test("params are not used for a body that is not a form, or when there are none", () => {
  assert.equal(
    entryToStep(
      entry({
        mimeType: "multipart/form-data; boundary=x",
        params: [{ name: "password", value: "pw" }],
      })
    ).body,
    null
  );
  assert.equal(entryToStep(entry({ mimeType: FORM, params: [] })).body, null);
  assert.equal(
    entryToStep(entry({ mimeType: FORM, text: "", params: [] })).body,
    ""
  );
});

test("a field without a name is sent as recorded next to the variables of a sign-in", () => {
  const { ts } = generateBoth([
    formStep("=x&email=sam%40example.com&password=hunter2"),
  ]);

  assert.ok(
    ts.includes(
      `\`=x&email=\${encodeURIComponent(QADADDY_EMAIL)}&password=\${encodeURIComponent(QADADDY_PASSWORD)}\``
    ),
    ts
  );
});

// ---------- multipart/form-data ----------

const multipartStep = (fields: [disposition: string, value: string][]): Step =>
  formStep(multipart(fields), {
    type: `multipart/form-data; boundary=${BOUNDARY}`,
  });

test("a secret-named multipart field becomes an environment variable, sent as typed", () => {
  const steps = [
    multipartStep([
      ['name="user"', "sam"],
      ['name="password"', "hunter2 pw"],
      ['name="file"; filename="token.txt"', "file text"],
    ]),
  ];

  const { ts, bash } = generateBoth(steps);

  assert.deepEqual(variables(steps), [["QADADDY_PASSWORD", "hunter2 pw"]]);
  assert.ok(
    ts.includes(
      `name=\\"password\\"\\r\\n\\r\\n\${QADADDY_PASSWORD}\\r\\n--${BOUNDARY}\\r\\n`
    )
  );
  assert.ok(
    bash.includes(
      `name=\\"password\\"\r\n\r\n\${QADADDY_PASSWORD}\r\n--${BOUNDARY}\r\n`
    )
  );
  for (const script of [ts, bash]) {
    assert.ok(!script.includes("hunter2"), "the password is not in the script");
    assert.ok(
      script.includes("file text"),
      "an uploaded file is sent as recorded"
    );
    assert.doesNotMatch(script, /urlencode|encodeURIComponent/u);
  }
});

const PART = multipart([['name="password"', "hunter2 and more"]]);
for (const [where, end] of Object.entries({
  "before the value of a field": PART.indexOf("\r\n\r\n") + 2,
  "in the value of a field": PART.indexOf(" and more"),
})) {
  test(`a multipart body that was cut off ${where} has no field that can be read`, () => {
    const step = { ...multipartStep([]), body: PART.slice(0, end) };

    assert.deepEqual(formFields(step), { encoded: false, fields: [] });
  });
}

test("a multipart body without secrets is generated exactly as before", () => {
  const fields: [disposition: string, value: string][] = [
    ['name="user"', "sam"],
    ['name="note"', `it's "x"`],
  ];
  const body = multipart(fields);

  const { ts, bash } = generateBoth([multipartStep(fields)]);

  assert.ok(ts.includes(`, ${JSON.stringify(body)});`));
  assert.ok(bash.includes(`--data-raw '${body.replaceAll("'", "'\\''")}')`));
});

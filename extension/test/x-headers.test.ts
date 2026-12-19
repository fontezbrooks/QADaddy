// A header with "X-" follows the same secret rule as any other: the texts of the scripts and the saved file. page-headers.e2e.test.ts runs
// the scripts, and x-headers-refusals.test.ts has the refusal test.

import assert from "node:assert/strict";
import { test } from "node:test";

import { buildPlan, hardCoded } from "../lib/codegen.ts";
import { chainOf, fromHar } from "../lib/recording.ts";
import type { Recording } from "../lib/types.ts";
import { harEntry, jwt } from "./helpers.ts";
import {
  callWith,
  checkSecret,
  save,
  scriptsOf,
  variablesOf,
} from "./page-headers-shared.ts";
import { API, UUID, recordingOf } from "./refusal-recordings.ts";

const HEX = "8f010317cd0958832135bbeb9b5434b83550416af56f65f1";

// ---------- secrets ----------

const SECRET_NAMES: [name: string, variable: string][] = [
  ["X-Session-Id", "QADADDY_X_SESSION_ID"],
  ["x-session-id", "QADADDY_X_SESSION_ID"],
  ["X-SESSION", "QADADDY_X_SESSION"],
  ["X-Sid", "QADADDY_X_SID"],
  ["X-Sig", "QADADDY_X_SIG"],
  ["X-Signature", "QADADDY_X_SIGNATURE"],
  ["X-Amz-Signature", "QADADDY_X_AMZ_SIGNATURE"],
  ["X-Amz-Credential", "QADADDY_X_AMZ_CREDENTIAL"],
  ["X-JWT", "QADADDY_X_JWT"],
  ["X-XSRF", "QADADDY_X_XSRF"],
  ["X-Otp", "QADADDY_X_OTP"],
  ["X-Pin", "QADADDY_X_PIN"],
  ["X-Password", "QADADDY_X_PASSWORD"],
  // these were variables before
  ["X-Api-Key", "QADADDY_X_API_KEY"],
  ["X-CSRF-Token", "QADADDY_X_CSRF_TOKEN"],
  ["X-XSRF-TOKEN", "QADADDY_X_XSRF_TOKEN"],
  ["X-Auth", "QADADDY_X_AUTH"],
];
for (const [name, variable] of SECRET_NAMES) {
  test(`${name} is a secret by its name: a variable in each script, and hidden in the saved file`, () => {
    checkSecret({ [name]: "recorded-7q" }, "recorded-7q", variable);
  });
}

const SECRET_VALUES: Record<string, string> = {
  "a JWT": jwt({ sub: "42" }),
  "a bearer token": "Bearer abcdef",
  "a long random text": HEX,
  "a key with a word in front": "sk-live-abc123def456",
  "an address with a token": "https://app.test/next?lang=en&token=short1",
  "JSON with a key": '{"apiKey":"short1"}',
};
for (const [what, value] of Object.entries(SECRET_VALUES)) {
  test(`an X- header with a plain name and ${what} is a secret: a variable in each script, and hidden in the saved file`, () => {
    checkSecret({ "X-App-Data": value }, value, "QADADDY_X_APP_DATA");
  });
}

const ODD_VALUES: Record<string, string> = {
  "a single quote": "it's-recorded",
  "a double quote": 'a"recorded',
  "a command in $()": "$(touch recorded)",
  "a backtick": "`touch recorded`",
  "a line end": "a\nrecorded",
  "U+2028": "a\u2028recorded",
  "a letter that is not ASCII": "é-recorded",
};
for (const [what, value] of Object.entries(ODD_VALUES)) {
  test(`a secret X- header with ${what} is a variable, and its value is nowhere`, () => {
    const recording = callWith({ "X-Session-Id": value });

    assert.ok(variablesOf(recording).includes("QADADDY_X_SESSION_ID"));
    for (const text of [
      ...Object.values(scriptsOf(recording)),
      save(recording).text,
    ]) {
      assert.ok(!text.includes("-recorded") && !text.includes("touch"), text);
      assert.doesNotMatch(text, /[\n\u2028"]recorded/u);
    }
  });
}

test("a secret X- header without a value needs no variable: it is not sent, and a line in each script says so", () => {
  for (const name of ["X-Session-Id", "X-Api-Key", "X-Idempotency-Key"]) {
    const recording = callWith({ [name]: "" });

    assert.deepEqual(variablesOf(recording), ["QADADDY_AUTHORIZATION"]);
    for (const script of Object.values(scriptsOf(recording))) {
      assert.ok(script.includes(`The header ${name} is not sent: `), script);
    }
  }
});

test("with the secrets kept, the recorded value of an X- header is the default of its variable", () => {
  const { k6, ...scripts } = scriptsOf(
    callWith({ "X-Session-Id": "recorded-7q" }),
    false
  );
  for (const script of Object.values(scripts)) {
    assert.match(script, /QADADDY_X_SESSION_ID.*recorded-7q/u);
  }
  // A load test never holds a secret.
  assert.doesNotMatch(String(k6), /recorded-7q/u);
});

test("two X- headers whose names become one variable get a variable each when their values differ", () => {
  assert.deepEqual(
    variablesOf(callWith({ "X-Session-Id": "one", "X-Session.Id": "two" })),
    ["QADADDY_AUTHORIZATION", "QADADDY_X_SESSION_ID", "QADADDY_X_SESSION_ID_2"]
  );
});

// ---------- no secrets ----------

const TRACE = "4bf92f3577b34da6a3ce929d0e0e4736";
const NO_SECRETS: [name: string, value: string][] = [
  ["X-Requested-With", "XMLHttpRequest"],
  ["X-Amz-Date", "20261218T152922Z"],
  ["X-Amz-Content-Sha256", "UNSIGNED-PAYLOAD"],
  ["X-Tenant-Id", UUID],
  ["X-Tenant-Id", "acme-corp"],
  ["X-Client-Version", "2.14.0-9f8e7d6"],
  ["X-Forwarded-For", "203.0.113.7, 10.0.0.1"],
  ["X-Forwarded-For", "2001:db8:85a3::8a2e:370:7334"],
  ["X-HTTP-Method-Override", "PATCH"],
  ["X-Device-Id", UUID],
  ["X-Note", "é"],
  // What tells one request from another is as random as a key, and is none.
  ["X-Request-Id", UUID],
  ["X-Request-Id", TRACE],
  ["X-Correlation-Id", TRACE],
  ["X-Trace-Id", TRACE],
  ["X-Span-Id", "a0f067aa0ba902b7"],
  ["X-B3-TraceId", TRACE],
  ["X-B3-SpanId", "a0f067aa0ba902b7"],
  ["X-B3-ParentSpanId", "a0f067aa0ba902b7"],
  ["X-Amzn-Trace-Id", "Root=1-67891233-abcdef012345678912345678"],
  ["X-Cloud-Trace-Context", `${TRACE}/1;o=1`],
  ["X-NewRelic-ID", "VgcGUFZXGwYDVFNXBwQ="],
  // The same ids without "X-".
  ["request-id", TRACE],
  ["correlation-id", TRACE],
  ["Correlation-ID", TRACE],
  ["trace-id", TRACE],
  ["TRACE-ID", TRACE],
  ["span-id", "a0f067aa0ba902b7"],
];
for (const [name, value] of NO_SECRETS) {
  test(`${name}: ${value} is no secret, so it is sent and saved as it was recorded`, () => {
    const recording = callWith({ [name]: value });

    assert.deepEqual(variablesOf(recording), ["QADADDY_AUTHORIZATION"]);
    for (const script of Object.values(scriptsOf(recording))) {
      assert.ok(script.includes(value), script);
    }
    assert.ok(save(recording).text.includes(JSON.stringify(value)));
  });
}

test("a plain X- header without a value is written into each script as before, with no line about it", () => {
  for (const script of Object.values(scriptsOf(callWith({ "X-Note": "" })))) {
    assert.match(script, /X-Note(?:": ""|: ')/u);
    assert.doesNotMatch(script, /The header .* is not sent/u);
  }
});

for (const [name, variable] of [
  ["X-Request-Id", "QADADDY_X_REQUEST_ID"],
  ["correlation-id", "QADADDY_CORRELATION_ID"],
  ["Trace-Id", "QADADDY_TRACE_ID"],
  ["span-id", "QADADDY_SPAN_ID"],
] as const) {
  test(`${name} that holds a token all the same is a secret`, () => {
    const token = jwt({ sub: "42" });

    checkSecret({ [name]: token }, token, variable);
    checkSecret({ [name]: "Bearer abcdef" }, "abcdef", variable);
  });
}

test("an id that tells no request from another is a secret when its value looks like a key, with X- or without", () => {
  checkSecret({ "X-Device-Id": HEX }, HEX, "QADADDY_X_DEVICE_ID");
  checkSecret({ "device-id": HEX }, HEX, "QADADDY_DEVICE_ID");
});

// ---------- a new key in each run ----------

const newValuesOf = (recording: Recording) => {
  const { steps, activeLinks } = chainOf(recording);
  return buildPlan(steps, activeLinks, true).newValues;
};

test("an X-Idempotency-Key is made new by the script, needs no variable, and keeps its quotes, also from the saved file", () => {
  for (const [value, isQuoted] of [
    ['"key-of-the-recording-1"', true],
    ["key-of-the-recording-1", false],
  ] as const) {
    const recording = callWith({ "X-Idempotency-Key": value });
    const saved = save(recording);

    for (const one of [recording, fromHar(saved.text)]) {
      assert.deepEqual(newValuesOf(one), [
        { name: "IDEMPOTENCY_KEY", isQuoted },
      ]);
      assert.deepEqual(variablesOf(one), ["QADADDY_AUTHORIZATION"]);
    }
    assert.ok(saved.isSameScript);
    for (const text of [...Object.values(scriptsOf(recording)), saved.text]) {
      assert.ok(!text.includes("key-of-the-recording"), text);
    }
  }
});

test("two calls that share one key still share one when one of them names it without X-", () => {
  const entries = ["X-Idempotency-Key", "Idempotency-Key"].map((name, index) =>
    harEntry({
      method: "POST",
      url: `${API}/notes`,
      headers: { [name]: "key-a" },
      second: index + 1,
    })
  );

  assert.equal(newValuesOf(recordingOf(entries)).length, 1);
});

// ---------- linked, old files and the panel ----------

const linkedTo = (name: string): Recording =>
  recordingOf([
    harEntry({ url: `${API}/start`, response: { given: HEX }, second: 1 }),
    harEntry({ url: `${API}/notes`, headers: { [name]: HEX }, second: 2 }),
  ]);
for (const name of [
  "X-CSRF-Token",
  "X-Session-Id",
  "X-Idempotency-Key",
  "X-App-Data",
]) {
  test(`${name} with a value that an earlier answer gave takes it from that answer, and needs no variable`, () => {
    const recording = linkedTo(name);

    assert.deepEqual(variablesOf(recording), []);
    for (const [kind, script] of Object.entries(scriptsOf(recording))) {
      assert.ok(!script.includes(HEX), kind);
      assert.ok(kind === "refusal" || /\.given|R1_GIVEN/u.test(script), script);
    }
  });
}

test("the answer that gave an X-Session-Id is not printed", () => {
  const { steps, activeLinks } = chainOf(linkedTo("X-Session-Id"));

  assert.equal(
    buildPlan(steps, activeLinks, true).steps[0]?.hidden,
    "a later step sends a value from it in a secret header"
  );
});

test("a file that an older QADaddy saved with an X-Session-Id in clear shows it in no script", () => {
  // As 0.2.0 wrote it: an idempotency key is hidden, and a session is not.
  const file = save(callWith({ "X-Note": "hi" })).text.replace(
    '"name": "X-Note"',
    `"name": "X-Session-Id", "value": "${HEX}" }, { "name": "X-Idempotency-Key", "value": "qadaddy-redacted-2" }, { "name": "X-Note"`
  );
  const opened = fromHar(file);

  assert.equal(opened.isCleaned, true);
  assert.deepEqual(variablesOf(opened), [
    "QADADDY_AUTHORIZATION",
    "QADADDY_X_SESSION_ID",
  ]);
  for (const script of Object.values(scriptsOf(opened))) {
    assert.ok(
      !script.includes(HEX) && !script.includes("qadaddy-redacted"),
      script
    );
    assert.ok(script.includes("hi"));
  }
});

test("the panel marks a plain id in an X- header as sent from the recording, and not one that is a variable", () => {
  const { steps, activeLinks, unlinked } = chainOf(
    callWith({ "X-Tenant-Id": UUID, "X-Session-Id": HEX })
  );

  assert.deepEqual(
    hardCoded(unlinked, steps, activeLinks).map(({ value }) => value),
    [UUID]
  );
});

// What a script makes of a saved file in which the name of a header or a cookie had a secret in it. The site knows the real name only, so the
// header is not sent under the name of the stand-in, and the script says so.

import assert from "node:assert/strict";
import { test } from "node:test";

import { GENERATORS, chainOf, refusalTest } from "../lib/recording.ts";
import { standInsIn } from "../lib/stand-ins.ts";
import type { Entry, Recording } from "../lib/types.ts";
import { harEntry, jwt } from "./helpers.ts";
import { API, opened, post, recordingOf, save } from "./redact-shared.ts";

const TOKEN = "MarkerAbcDefgh1234";
// With a time at which it ends, so that its stand-in is a signed token too.
const SIGNED = jwt({ sub: "m", exp: 1_900_000_000 });
const LEFT_OUT =
  /^\s*(?:#|\/\/) The header \S*(?:redacted|9000000|eyJyZWRhY3RlZCI6)\S* is not sent: its name had a secret in it, which was taken out when the recording was saved\.$/gmu;

const signIn = (secret = TOKEN): Entry =>
  harEntry({
    url: `${API}/me`,
    headers: { Authorization: `Bearer ${secret}` },
    response: { csrf: "made-up-value-1a2b3c" },
  });

const scriptsOf = (recording: Recording): [string, string][] => {
  const { steps, activeLinks } = chainOf(recording);
  return [
    ...Object.entries(GENERATORS).map(
      ([format, generate]): [string, string] => [
        format,
        generate(steps, activeLinks, { redact: true }),
      ]
    ),
    ["refusals", refusalTest(recording).text],
  ];
};
/** The lines of a script that are no comments. */
const codeOf = (script: string): string =>
  script
    .split("\n")
    .filter((line) => !/^\s*(?:#|\/\/|\*|\/\*)/u.test(line))
    .join("\n");

for (const [what, secret, name] of [
  ["a token", TOKEN, `X-${TOKEN}`],
  ["a token, without X- in front", TOKEN, `Trace-${TOKEN}`],
  ["a token of digits", "471147471147", "X-471147471147"],
  ["a token of digits between others", "471147471147", "X-14711474711472"],
  ["a signed token", SIGNED, `X-${SIGNED}`],
  ["a token that looks like a path", "/marker/abc/1234", "X-/marker/abc/1234"],
] as const) {
  for (const [from, value] of [
    ["a recorded value", "1"],
    ["a value from an earlier answer", "made-up-value-1a2b3c"],
  ] as const) {
    test(`a header with ${from} and ${what} in its name is left out of each script of a saved file, with a line`, () => {
      const recording = opened([
        signIn(secret),
        post("/rooms", { a: 1 }, { headers: { [name]: value, "X-Near": "2" } }),
      ]);

      for (const [format, script] of scriptsOf(recording)) {
        if (format !== "refusals") {
          assert.equal(script.match(LEFT_OUT)?.length, 1, format);
          assert.match(codeOf(script), /X-Near/u, format);
        }
        assert.deepEqual(standInsIn(codeOf(script)), [], format);
        assert.doesNotMatch(codeOf(script), /9000000\d{5}/u, format);
        assert.ok(!script.includes(secret), format);
      }
    });
  }
}

test("saving says that the script of the file differs when the name of a header had a secret in it", () => {
  const named = harEntry({
    url: `${API}/rooms`,
    headers: { [`X-${TOKEN}`]: "1" },
  });

  assert.equal(save([signIn(), named]).isSameScript, false);
});

test("a secret in the name of a cookie changes no script: the cookie comes from the answer, or from a variable", () => {
  const cookie = `sid-${TOKEN}`;
  const read = harEntry({
    url: `${API}/rooms`,
    headers: { Cookie: `${cookie}=abc` },
  });
  const set = harEntry({
    method: "POST",
    url: `${API}/login`,
    body: { name: "a" },
    responseHeaders: { "Set-Cookie": `${cookie}=abc; Path=/` },
  });

  for (const entries of [
    [signIn(), read],
    [signIn(), set, read],
  ]) {
    const { steps, activeLinks } = chainOf(recordingOf(entries));
    const saved = scriptsOf(opened(entries));

    assert.ok(save(entries).isSameScript);
    for (const [format, generate] of Object.entries(GENERATORS)) {
      const script = saved.find(([name]) => name === format)?.[1];
      assert.equal(script, generate(steps, activeLinks, { redact: true }));
    }
  }
});

test("two cookies whose names differ only in letter case stay two cookies, so the script still takes the one of the sign-in", () => {
  const small = TOKEN.toLowerCase();
  for (const [before, after] of [
    [`SID-${small}`, `sid-${small}`],
    [`sid-${small}`, `sid-${TOKEN}`],
  ]) {
    const entries = [
      signIn(),
      harEntry({ url: `${API}/a`, headers: { Cookie: `${before}=old` } }),
      harEntry({
        method: "POST",
        url: `${API}/login`,
        body: { name: "a" },
        responseHeaders: { "Set-Cookie": `${after}=new; Path=/` },
      }),
      harEntry({
        url: `${API}/b`,
        headers: { Cookie: `${before}=old; ${after}=new` },
      }),
    ];

    assert.ok(save(entries).isSameScript);
  }
});

test("a header whose name only looks a little like a stand-in is sent as before", () => {
  const entry = harEntry({
    url: `${API}/rooms`,
    headers: { "X-Redacted": "1", "X-Qadaddy": "2" },
  });

  for (const [format, script] of scriptsOf(recordingOf([entry]))) {
    if (format !== "refusals") {
      assert.match(codeOf(script), /X-Redacted/u, format);
      assert.match(codeOf(script), /X-Qadaddy/u, format);
    }
  }
});

// QADaddy does not guess whether a cookie is a sign-in: a session cookie that no replayed call sets is the one the browser had, and every
// export sends it or names it (lib/plan.ts, lib/openapi-sign-in.ts). Codex threads on PR 99: an auth callback GET, and a form that signs in
// the session a page load handed out.

import assert from "node:assert/strict";
import { test } from "node:test";

import { cookieNote } from "../lib/codegen.ts";
import { GENERATORS, chainOf, openApiOf, postmanOf } from "../lib/recording.ts";
import { CASES } from "./session-shared.ts";

for (const { what, name, value, recording } of CASES) {
  const { steps, activeLinks } = chainOf(recording);

  test(`when ${what}, the TypeScript, bash and Playwright scripts send that session, with Redact secrets off`, () => {
    for (const language of ["typescript", "bash", "playwright"] as const) {
      const script = GENERATORS[language](steps, activeLinks, {
        redact: false,
      });

      assert.ok(script.includes("QADADDY_COOKIE"), language);
      assert.ok(script.includes(`${name}=${value}`), language);
    }
  });

  test(`when ${what}, the load test, the collection and the panel name QADADDY_COOKIE`, () => {
    const load = GENERATORS.k6(steps, activeLinks, { redact: false });

    assert.ok(load.includes("QADADDY_COOKIE"));
    assert.ok(postmanOf(recording).text.includes("QADADDY_COOKIE"));
    assert.ok(cookieNote(steps).includes("QADADDY_COOKIE"));
  });

  test(`when ${what}, the OpenAPI draft names the cookie as a way to sign in`, () => {
    const { text } = openApiOf([recording]);

    assert.ok(text.includes(`cookie-${name}`));
    assert.ok(!text.includes(value));
  });
}

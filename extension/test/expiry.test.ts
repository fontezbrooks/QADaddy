// The run line of a script, and the expiry time of a recorded token. Pure: no server.

import assert from "node:assert/strict";
import { test } from "node:test";

import { generateBash, generateTypeScript, howToRun } from "../lib/codegen.ts";
import { correlate } from "../lib/correlate.ts";
import type { Step } from "../lib/types.ts";
import { itemAt, jwt, makeStep, there } from "./helpers.ts";

const API = "https://api.example.com";
const OTHER = "https://other.example.com";
const EXP = Date.UTC(2026, 11, 15, 17, 30) / 1000;
const COMMENT = "The recorded token expires at 2026-12-15T17:30:00Z.";
const get = (url: string, name: string, value: string): Step =>
  makeStep({ url, headers: [{ name, value }] });
const generateBoth = (steps: Step[], options?: { redact?: boolean }) => {
  const { links } = correlate(steps);
  return {
    ts: generateTypeScript(steps, links, options),
    bash: generateBash(steps, links, options),
  };
};

test("the expiry of a recorded JWT is written beside its variable, with the secrets redacted or not", () => {
  // its payload has "-" or "_" in base64url
  const token = `Bearer ${jwt({ exp: EXP, name: "Zoë ÿ?>" })}`;
  const steps = [get(`${API}/me`, "Authorization", token)];

  const hidden = generateBoth(steps);
  const open = generateBoth(steps, { redact: false });

  assert.ok(
    hidden.ts.includes(`missing("QADADDY_AUTHORIZATION"); // ${COMMENT}\n`)
  );
  assert.ok(hidden.bash.includes(`was redacted)} # ${COMMENT}\n`));
  for (const script of [hidden.ts, hidden.bash]) {
    assert.ok(!script.includes(itemAt(token.split("."), 1)));
  }
  assert.ok(open.ts.includes(`?? ${JSON.stringify(token)}; // ${COMMENT}\n`));
  assert.ok(open.bash.includes(`:-'${token}'} # ${COMMENT}\n`));
  assert.ok(
    open.ts.includes(
      "QADADDY_AUTHORIZATION='Bearer <new token>' node chain.mts"
    ),
    "a script that holds the token says how to replace it"
  );
});

test("a token without a readable expiry adds nothing to the script", () => {
  const values = [
    "Bearer demo-token",
    `Bearer ${jwt({ sub: "sam" })}`,
    `Bearer ${jwt({ exp: "soon" })}`,
    `Bearer ${jwt({ exp: 1e300 })}`,
    `Bearer ${jwt({ exp: -5 })}`,
    "Bearer a.b.c",
    "Bearer 1.2.3",
    "Basic c2FtOnB3",
  ];

  for (const value of values) {
    const { ts, bash } = generateBoth([
      get(`${API}/me`, "Authorization", value),
    ]);
    for (const script of [ts, bash]) {
      assert.doesNotMatch(script, /expire|new token/u, value);
    }
  }
});

test("a token in a header of its own is passed without a scheme, and each address names its own token", () => {
  const steps = [
    get(`${API}/me`, "X-Access-Token", jwt({ exp: EXP })),
    get(`${OTHER}/me`, "X-Access-Token", jwt({ exp: EXP + 60 })),
  ];

  const { ts, bash } = generateBoth(steps);

  for (const script of [ts, bash.replaceAll("'\\''", "'")]) {
    // bash holds the command in single quotes
    assert.ok(
      script.includes(
        "QADADDY_X_ACCESS_TOKEN='<new token>' QADADDY_X_ACCESS_TOKEN_2='...'"
      )
    );
    assert.ok(
      script.includes(
        "QADADDY_X_ACCESS_TOKEN='...' QADADDY_X_ACCESS_TOKEN_2='<new token>'"
      )
    );
    assert.ok(
      script.includes("The recorded token expires at 2026-12-15T17:31:00Z.")
    );
  }
});

test("the script says which Node runs it, what to save it as, and that ts-node does not", () => {
  const steps = [get(`${API}/me`, "Authorization", "Bearer demo-token")];
  const { links } = correlate(steps);
  const { ts } = generateBoth(steps);

  const typescript = howToRun("typescript", steps, links);
  const bash = howToRun("bash", steps, links);

  assert.deepEqual(typescript, {
    file: "chain.mts",
    intro:
      "Save as chain.mts and run with Node 22.18 or newer (on Node 23: 23.6 or newer):",
    command: "QADADDY_AUTHORIZATION='...' node chain.mts",
  });
  assert.equal(
    there(bash, "how to run bash").command,
    "QADADDY_AUTHORIZATION='...' bash chain.sh"
  );
  assert.ok(ts.includes(`// ${typescript.intro}  ${typescript.command}\n`));
  assert.match(ts, /^\/\/ .*npx ts-node.*TypeScript 7/mu);
  assert.equal(
    there(
      howToRun("typescript", steps, links, { redact: false }),
      "how to run it"
    ).command,
    "node chain.mts"
  );
  assert.equal(howToRun("typescript", [], []), null, "nothing to run");
  assert.equal(
    howToRun(
      "bash",
      steps.map((step) => ({ ...step, leftOut: "a reason" })),
      []
    ),
    null,
    "nothing to run"
  );
});

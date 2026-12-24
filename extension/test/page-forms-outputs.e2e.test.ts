// What finds the sign-in form goes into each output that reads a page: the recorded path of the page, the address of the form and the
// names of the fields its POST sent. The site chooses all three, so each holds a marker here, written so that it would call `leaked` if
// it got out of its quotes. The TypeScript outputs and the JavaScript of the collection are parsed; the bash script is run with a
// stand-in for its helper, which gets back what the recording said. All values are made up.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";

import ts from "typescript";

import { generateBash, generateTypeScript } from "../lib/codegen.ts";
import { generateK6 } from "../lib/k6.ts";
import { addressOf } from "../lib/page-inputs.ts";
import { buildPlan } from "../lib/plan.ts";
import { generatePlaywright } from "../lib/playwright.ts";
import { chainOf, postmanOf, refusalTest } from "../lib/recording.ts";
import type { Entry, Recording } from "../lib/types.ts";
import { harEntry } from "./helpers.ts";
import { recordingOf } from "./redact-shared.ts";

const LINE_SEPARATOR = String.fromCodePoint(0x20_28);
const PARAGRAPH_SEPARATOR = String.fromCodePoint(0x20_29);

/** What can end a comment, a string, a template literal or a command, around the call. */
const MARKERS: Record<string, (call: string) => string> = {
  "a line end": (call) => `\n${call}\n`,
  "a carriage return": (call) => `\r${call}\r`,
  "a line separator": (call) => `${LINE_SEPARATOR}${call}//${LINE_SEPARATOR}`,
  "a paragraph separator": (call) =>
    `${PARAGRAPH_SEPARATOR}${call}//${PARAGRAPH_SEPARATOR}`,
  "single quotes": (call) => `';${call};'`,
  "double quotes": (call) => `";${call};"`,
  backticks: (call) => `\`;${call};\``,
  "a command in $()": (call) => `$(${call})`,
  "a template expression": (call) => `\${${call}}`,
  "a backslash before a quote": (call) => `\\';${call};\\";${call};\\\`;//`,
};

const SITE = "https://forms.test";
const TOKEN = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
const PASSWORD = "made-up-pass-1";

/** `text` as an HTML attribute writes it, so that the page reads it back as it is. */
const attribute = (text: string): string =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

/** A form sign-in whose page, form address and token field name hold `mark`, then a call with its session. */
const recordingWith = (mark: string): Recording => {
  const page = `${SITE}/login?${encodeURIComponent(mark)}=1`;
  const html = `<form action="/news"><input name="t" value="x"></form><form method="post" action="${attribute(`/in/${mark}`)}"><input type="hidden" name="${attribute(mark)}" value="${TOKEN}"><input name="password" type="password"></form>`;
  const entries: Entry[] = [
    harEntry({
      url: page,
      resourceType: "document",
      response: html,
      mimeType: "text/html",
    }),
    harEntry({
      method: "POST",
      url: `${SITE}/in/${encodeURIComponent(mark)}`,
      resourceType: "document",
      type: "application/x-www-form-urlencoded",
      body: `${encodeURIComponent(mark)}=${TOKEN}&password=${PASSWORD}`,
      status: 303,
      second: 1,
      responseHeaders: {
        Location: "/",
        "Set-Cookie": "sid=made-up-session; Path=/",
      },
      mimeType: "x-unknown",
      text: "",
    }),
    harEntry({
      url: `${SITE}/api/rooms`,
      headers: { Cookie: "sid=made-up-session" },
      response: { rooms: [] },
      second: 2,
    }),
  ];
  return recordingOf(entries);
};

/** `text` in quotes as the collection writes it: it writes the two line separators as escapes, which mean the same. */
const written = (text: string): string =>
  JSON.stringify(text)
    .replaceAll(LINE_SEPARATOR, String.raw`\u2028`)
    .replaceAll(PARAGRAPH_SEPARATOR, String.raw`\u2029`);

/** What finds the forms of the page load, as the plan of the recording has it. */
const formsOf = (recording: Recording): unknown => {
  const { steps, activeLinks } = chainOf(recording);
  return buildPlan(steps, activeLinks, false).steps[0]?.forms;
};

/** What is wrong with `code`: where it does not parse, and where `leaked` is code. */
const faultsIn = (code: string): string[] => {
  const { diagnostics = [] } = ts.transpileModule(code, {
    reportDiagnostics: true,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
    },
  });
  const file = ts.createSourceFile(
    "script.ts",
    code,
    ts.ScriptTarget.ES2022,
    true
  );
  const leaks: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && node.text === "leaked") {
      leaks.push(node.parent.getText(file).slice(0, 80));
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return [
    ...diagnostics.map(({ messageText }) =>
      ts.flattenDiagnosticMessageText(messageText, " ")
    ),
    ...leaks,
  ];
};

/** The scripts of a collection, each as one text. */
const collectionScripts = (text: string): string[] => {
  const scripts: string[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) {
        visit(item);
      }
      return;
    }
    if (value === null || typeof value !== "object") {
      return;
    }
    const exec = "exec" in value ? value.exec : undefined;
    if (Array.isArray(exec)) {
      scripts.push(exec.join("\n"));
    }
    for (const item of Object.values(value)) {
      visit(item);
    }
  };
  visit(JSON.parse(text));
  return scripts;
};

const OUTPUTS: Record<string, (recording: Recording) => string[]> = {
  TypeScript: (recording) => {
    const { steps, activeLinks } = chainOf(recording);
    return [generateTypeScript(steps, activeLinks, { redact: false })];
  },
  Playwright: (recording) => {
    const { steps, activeLinks } = chainOf(recording);
    return [generatePlaywright(steps, activeLinks, { redact: false })];
  },
  "load test": (recording) => {
    const { steps, activeLinks } = chainOf(recording);
    return [generateK6(steps, activeLinks, { redact: false })];
  },
  "refusal test": (recording) => [
    refusalTest(recording, { redact: false }).text,
  ],
  collection: (recording) => collectionScripts(postmanOf(recording).text),
};

for (const [what, around] of Object.entries(MARKERS)) {
  const mark = around("leaked()");

  test(`${what} in the page, the form address and a field name is found again by the plan`, () => {
    assert.deepEqual(formsOf(recordingWith(mark)), {
      page: `/login${new URL(`${SITE}/login?${encodeURIComponent(mark)}=1`).search}`,
      forms: [
        {
          place: 2,
          action: addressOf(`/in/${mark}`, ""),
          names: [mark, "password"],
        },
      ],
    });
  });

  for (const [output, textsOf] of Object.entries(OUTPUTS)) {
    test(`${what} in what finds the sign-in form stays text in the ${output}`, () => {
      const texts = textsOf(recordingWith(mark));
      const address = addressOf(`/in/${mark}`, "");

      assert.ok(
        texts.some((text) =>
          [JSON.stringify(address), written(address)].some((one) =>
            text.includes(one)
          )
        ),
        "the output has no finder"
      );
      assert.deepEqual(texts.flatMap(faultsIn), []);
    });
  }

  test(`${what} in what finds the sign-in form reaches the helper of the bash script as it was recorded`, () => {
    const recording = recordingWith(mark);
    const { steps, activeLinks } = chainOf(recording);
    const script = generateBash(steps, activeLinks, { redact: false });
    const line = /^R1=\$\(inputs_of [\s\S]*? <<<"\$R1"\)$/mu.exec(script)?.[0];
    assert.ok(line !== undefined, "the script reads no page");

    const given = execFileSync(
      "bash",
      [
        "-c",
        `inputs_of() { printf '%s' "$1"; }\nleaked() { echo LEAKED; }\n${line}\nprintf '%s' "$R1"`,
      ],
      { encoding: "utf-8" }
    );

    assert.deepEqual(JSON.parse(given), formsOf(recording));
  });
}

// ---------- with the secrets left out ----------

const PAGE_SECRET = "made-up-page-secret-7d1e";

const SECRET_QUERY = `access_token=${PAGE_SECRET}&next=%2F`;

/**
 * A form sign-in that posts to an address with a secret in its query, then a call with its session. Without `action`, the page address
 * holds it, and the form has no action of its own, so it posts to that address. With `action`, the form holds it in its own action, on
 * a plain page.
 */
const secretPageRecording = (action?: string): Recording => {
  const page = action === undefined ? `/login?${SECRET_QUERY}` : "/login";
  const actionAttribute = action === undefined ? "" : ` action="${action}"`;
  const html = `<form action="/news"><input name="t" value="x"></form><form method="post"${actionAttribute}><input type="hidden" name="form_token" value="${TOKEN}"><input name="password" type="password"></form>`;
  return recordingOf([
    harEntry({
      url: `${SITE}${page}`,
      resourceType: "document",
      response: html,
      mimeType: "text/html",
    }),
    harEntry({
      method: "POST",
      url: `${SITE}${action ?? page}`,
      resourceType: "document",
      type: "application/x-www-form-urlencoded",
      body: `form_token=${TOKEN}&password=${PASSWORD}`,
      status: 303,
      second: 1,
      responseHeaders: {
        Location: "/",
        "Set-Cookie": "sid=made-up-session; Path=/",
      },
      mimeType: "x-unknown",
      text: "",
    }),
    harEntry({
      url: `${SITE}/api/rooms`,
      headers: { Cookie: "sid=made-up-session" },
      response: { rooms: [] },
      second: 2,
    }),
  ]);
};

const SECRET_ACTION = `/session?${SECRET_QUERY}`;
/** Where the secret is, and the recording that has it there. */
const SECRET_PLACES: [where: string, recording: () => Recording][] = [
  ["its page address", () => secretPageRecording()],
  ["the action of its form", () => secretPageRecording(SECRET_ACTION)],
];

const REDACTED: Record<string, (recording: Recording) => string[]> = {
  TypeScript: (recording) => {
    const { steps, activeLinks } = chainOf(recording);
    return [generateTypeScript(steps, activeLinks, { redact: true })];
  },
  bash: (recording) => {
    const { steps, activeLinks } = chainOf(recording);
    return [generateBash(steps, activeLinks, { redact: true })];
  },
  Playwright: (recording) => {
    const { steps, activeLinks } = chainOf(recording);
    return [generatePlaywright(steps, activeLinks, { redact: true })];
  },
  "load test": (recording) => {
    const { steps, activeLinks } = chainOf(recording);
    return [generateK6(steps, activeLinks, { redact: true })];
  },
  "refusal test": (recording) => [
    refusalTest(recording, { redact: true }).text,
  ],
  collection: (recording) => collectionScripts(postmanOf(recording).text),
};

test("with the secrets left out, the plan finds the form by the path of its page, without the query", () => {
  const { steps, activeLinks } = chainOf(secretPageRecording());

  assert.deepEqual(buildPlan(steps, activeLinks, true).steps[0]?.forms, {
    page: "/login",
    pathOnly: true,
    forms: [{ place: 2, action: "/login", names: ["form_token", "password"] }],
  });
});

test("with the secrets kept, the plan finds the form by its page with the query, as before", () => {
  const { steps, activeLinks } = chainOf(secretPageRecording());
  const page = `/login?access_token=${PAGE_SECRET}&next=%2F`;

  assert.deepEqual(buildPlan(steps, activeLinks, false).steps[0]?.forms, {
    page,
    forms: [{ place: 2, action: page, names: ["form_token", "password"] }],
  });
});

test("with the secrets left out, the plan finds a form with a secret in its own action by the path of that action", () => {
  const { steps, activeLinks } = chainOf(secretPageRecording(SECRET_ACTION));

  assert.deepEqual(buildPlan(steps, activeLinks, true).steps[0]?.forms, {
    page: "/login",
    pathOnly: true,
    forms: [
      { place: 2, action: "/session", names: ["form_token", "password"] },
    ],
  });
});

test("with the secrets kept, the plan finds a form by its own action with the query, as before", () => {
  const { steps, activeLinks } = chainOf(secretPageRecording(SECRET_ACTION));

  assert.deepEqual(
    buildPlan(steps, activeLinks, false).steps[0]?.forms?.forms[0]?.action,
    SECRET_ACTION
  );
});

for (const [where, recording] of SECRET_PLACES) {
  for (const [output, textsOf] of Object.entries(REDACTED)) {
    test(`with the secrets left out, the ${output} finds the sign-in form without the secret in ${where}`, () => {
      const texts = textsOf(recording());

      assert.deepEqual(
        texts.filter((text) => text.includes(PAGE_SECRET)).length,
        0,
        `the secret in ${where} is in the output`
      );
      assert.ok(
        texts.some((text) => text.includes('"page":"/login"')),
        "the output has no finder"
      );
    });
  }
}

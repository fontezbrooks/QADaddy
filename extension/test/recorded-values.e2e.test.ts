// No recorded value may become code in a script. Every field of a recording holds a marker here, written so that it would
// call `leaked` if it got out of its quotes, its comment or its template literal. The bash script is run, with stand-ins
// for curl and for `leaked`, and the TypeScript outputs are parsed. So a place that nobody thought of is found too.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { after, before, test } from "node:test";

import ts from "typescript";

import {
  buildPlan,
  generateBash,
  generateTypeScript,
  requiredNames,
} from "../lib/codegen.ts";
import { generatePlaywright } from "../lib/playwright.ts";
import {
  browserTest,
  chainOf,
  fromHar,
  refusalTest,
} from "../lib/recording.ts";
import type { Recording } from "../lib/types.ts";

/** What can end a comment, a string, a template literal or a command, around the call. */
const MARKERS: Record<string, (call: string) => string> = {
  "a line end": (call) => `\n${call}\n`,
  "a carriage return": (call) => `\r${call}\r`,
  "a line separator": (call) => `\u2028${call}//\u2028`,
  "a paragraph separator": (call) => `\u2029${call}//\u2029`,
  "the end of a comment": (call) => `*/${call}/*`,
  "single quotes": (call) => `';${call};'`,
  "double quotes": (call) => `";${call};"`,
  backticks: (call) => `\`;${call};\``,
  "a backtick command": (call) => `\`${call}\``,
  "a command in $()": (call) => `$(${call})`,
  "a template expression": (call) => `\${${call}}`,
  "a backslash before a quote": (call) =>
    `\\';${call};\\";${call};\\\`;${call};//`,
  "a backslash before ${": (call) => `\\\${${call}}`,
  "a backslash at the end": (call) => `${call}\\`,
  "a pipe": (call) => `|${call}|`,
  "an ampersand": (call) => `&${call}&`,
  "a semicolon": (call) => `;${call};#`,
  brackets: (call) => `)]};${call};({[`,
  "a dash in front": (call) => `-${call}`,
  "a here-document": (call) => `\nEOF\n${call}\n`,
};

const ID = "room-4f9a2c7e11";
const ITEM = "item-88aa77bb66";
const LOST = "thing-55cc44dd33";
const jwt = [{ alg: "none" }, { exp: 1_760_000_000 }]
  .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
  .join(".");

interface Call {
  path?: string;
  host?: string;
  headers?: Record<string, string>;
  type?: string;
  body?: string;
  answer?: unknown;
  answerType?: string;
  setCookie?: string;
}

const time = (second: number): string =>
  new Date(Date.UTC(2026, 11, 14, 18, 0, second)).toISOString();

/** The text of a file whose calls and actions have `mark` in every field. `kind` says what else is special. */
const fileWith = (
  mark: string,
  kind: "whole" | "blocked" | "left out"
): string => {
  const oddHost = `http://h${mark}.test`;
  const form = new URLSearchParams([
    [mark, mark],
    ["password", mark],
    [`user[${mark}secret]`, mark],
    ["id", ITEM],
    ["email", `${mark}@a.test`],
  ]).toString();
  const multipart = `--X\r\nContent-Disposition: form-data; name="${mark.replaceAll('"', "")}"\r\n\r\n${mark}\r\n--X\r\nContent-Disposition: form-data; name="id"\r\n\r\n${ITEM}\r\n--X--\r\n`;
  const leftOut: Call = {
    path: `/${mark}?${mark}=${mark}`,
    headers: { "Next-Action": mark },
    answerType: "text/x-component",
    answer: LOST,
  };
  const whole: Call[] = [
    {
      path: "/login",
      body: JSON.stringify({
        email: "ada@a.test",
        password: mark,
        [mark]: mark,
        [`${mark}token`]: mark,
        list: [mark, 1],
      }),
      answer: {
        [mark]: ID,
        deep: { [`k${mark}`]: [{ [`${mark}k`]: ITEM }] },
        text: mark,
      },
      setCookie: `${mark}=${mark}; Path=/`,
    },
    {
      path: `/rooms/${ID}/${mark}?${mark}=${mark}&token=${mark}&id=${ITEM}#${mark}`,
      headers: {
        Accept: mark,
        "X-Note": mark,
        "X-Api-Key": mark,
        [`X-${mark}`]: mark,
        [mark]: ID,
        "X-Room": `Bearer ${ITEM}`,
        Prefer: mark,
        [`${mark}-`]: mark,
        [`${mark}-key`]: mark,
        apikey: mark,
        "Idempotency-Key": mark,
        "If-Match": mark,
        Cookie: `${mark}=${mark}`,
        Origin: "http://a.test",
      },
    },
    {
      path: "/graphql",
      body: JSON.stringify({
        operationName: mark,
        query: `mutation A { a(x: ${JSON.stringify(mark)}) }`,
        variables: { [mark]: ITEM, b: mark },
      }),
      headers: { Authorization: `Bearer ${jwt}.x` },
      answer: { data: { [mark]: mark } },
    },
    {
      path: "/graphql",
      body: JSON.stringify({
        operationName: mark,
        query: "query A { a }",
        variables: { [mark]: `other ${mark}` },
      }),
      answer: { data: { [mark]: 1 } },
    },
    { path: "/form", type: "application/x-www-form-urlencoded", body: form },
    {
      path: "/multipart",
      type: "multipart/form-data; boundary=X",
      body: multipart,
    },
    { path: "/text", type: `text/plain; ${mark}`, body: mark, answer: mark },
    { path: `/json/${ITEM}`, type: "application/json", body: mark },
    ...(URL.canParse(oddHost) ? [{ host: oddHost, path: `/${mark}` }] : []),
    leftOut,
    // long after the last action, so the browser test names it in a comment
    { path: `/late/${mark}`, body: "{}" },
  ];
  const calls = {
    whole,
    blocked: [leftOut, { path: `/things/${LOST}/${mark}` }],
    "left out": [leftOut],
  }[kind];
  const entries = calls.map(
    (
      {
        path = "/",
        host = "http://a.test",
        headers = {},
        type = "application/json",
        body,
        answer = {},
        answerType = "application/json",
        setCookie,
      },
      index
    ) => ({
      _resourceType: "fetch",
      startedDateTime: time(index + 2 + (path.startsWith("/late") ? 20 : 0)),
      time: 5,
      request: {
        method: body === undefined ? "GET" : "POST",
        url: `${host}${path}`,
        httpVersion: mark,
        headers: Object.entries({
          ...(body === undefined ? {} : { "Content-Type": type }),
          ...headers,
        }).map(([name, value]) => ({ name, value })),
        ...(body === undefined
          ? {}
          : { postData: { mimeType: type, text: body } }),
      },
      response: {
        status: 200,
        statusText: mark,
        httpVersion: mark,
        headers: [
          { name: "Content-Type", value: answerType },
          ...(setCookie === undefined
            ? []
            : [{ name: "Set-Cookie", value: setCookie }]),
        ],
        content: {
          mimeType: answerType,
          text: typeof answer === "string" ? answer : JSON.stringify(answer),
        },
      },
    })
  );

  const page = `http://a.test/rooms/${ID}/${mark}?${mark}=${mark}#${mark}`;
  const element = { tag: mark, name: mark };
  const locators = [
    ...["testid", "label", "placeholder", "text", "css"].map((by) => ({
      by,
      name: mark,
    })),
    {
      by: "role",
      role: "button",
      name: `${mark} ${ID}`,
      nth: 1,
      of: 3,
      isShown: true,
    },
  ];
  const actions = [
    { at: time(1), page: "http://a.test/", kind: "open" },
    ...locators.map((locator, index) => ({
      at: time(index + 1.5),
      page: "http://a.test/",
      kind: "click",
      element,
      locator,
    })),
    { at: time(8.2), page, kind: "open" },
    {
      at: time(8.4),
      page,
      kind: "fill",
      element,
      locator: locators[0],
      value: mark,
      leftAt: time(8.45),
      dialogs: [{ type: "confirm", isAccepted: true, at: time(8.45) }],
    },
    {
      at: time(8.5),
      page,
      kind: "select",
      element,
      locator: locators[1],
      value: mark,
      values: [mark, mark],
    },
    { at: time(8.6), page, kind: "frame", element },
    {
      at: time(8.7),
      page,
      kind: "click",
      element,
      locator: locators[2],
      row: { rows: [{ kind: "li", in: "text", id: ID }], locator: locators[3] },
    },
  ];
  return JSON.stringify({
    log: {
      entries,
      _QADaddy: {
        version: 1,
        secrets: "kept",
        skipFields: [mark],
        refusals: { openCalls: [mark, `no sign-in: ${mark}`] },
        actions,
      },
    },
  });
};

/**
 * A recording from which a refusal test is made, with calls that are tested, and calls named in its notes. The marked calls come
 * after it, with the cookie and the CSRF token of the session: one is tested, and one is named in a note.
 */
const refusalsWith = (mark: string): Recording => {
  const saved = fromHar(
    readFileSync(
      new URL("fixtures/demo-csrf-chain.har.json", import.meta.url),
      "utf-8"
    )
  );
  const last = saved.entries.at(-2) ?? saved.entries[0];
  if (last === undefined) {
    throw new Error("The fixture has no calls.");
  }
  const marked = [`mutation ${"A"} { a }`, "query B { b }"].map(
    (query, index) => ({
      ...last,
      startedDateTime: new Date(
        Date.parse(last.startedDateTime ?? "") + 1000 * (index + 1)
      ).toISOString(),
      request: {
        ...last.request,
        headers: [
          ...(last.request.headers ?? []).filter(
            ({ name }) => !/^accept$/iu.test(name)
          ),
          { name: "Accept", value: mark },
        ],
        url: `http://localhost:3000/api/${mark}/graphql?${mark}=${mark}`,
        postData: {
          mimeType: "application/json",
          text: JSON.stringify({
            operationName: mark,
            query,
            variables: { [mark]: mark },
          }),
        },
      },
      // A call that failed is named in a note: nothing shows what its right answer is.
      ...(index === 1 && last.response !== undefined
        ? { response: { ...last.response, status: 500 } }
        : {}),
    })
  );
  return {
    ...saved,
    entries: [...saved.entries, ...marked],
    refusals: { statuses: {}, openCalls: [mark, `other user: ${mark}`] },
  };
};

/** The recording of such a file, with `mark` in the method of most calls, also of the one that is left out. Opening a file refuses such a method, so it is put in afterwards. */
const recordingWith = (
  mark: string,
  kind: "whole" | "blocked" | "left out"
): Recording => {
  const recording = fromHar(fileWith(mark, kind));
  const entries = recording.entries.map((entry, index) =>
    index < 1 && kind === "whole"
      ? entry
      : { ...entry, request: { ...entry.request, method: `M${mark}` } }
  );
  return { ...recording, entries };
};
const KINDS = ["whole", "blocked", "left out"] as const;

// ---------- the TypeScript outputs ----------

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
    if (ts.isIdentifier(node) && /^m?leaked$/iu.test(node.text)) {
      leaks.push(
        `line ${file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1}: ${node.parent.getText(file).slice(0, 80)}`
      );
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

const OUTPUTS: Record<
  string,
  (recording: Recording, redact: boolean) => string
> = {
  TypeScript: (recording, redact) => {
    const { steps, activeLinks } = chainOf(recording);
    return generateTypeScript(steps, activeLinks, { redact });
  },
  Playwright: (recording, redact) => {
    const { steps, activeLinks } = chainOf(recording);
    return generatePlaywright(steps, activeLinks, { redact });
  },
  browser: (recording, redact) => browserTest(recording, { redact }).text,
  refusal: (recording, redact) => refusalTest(recording, { redact }).text,
  "refusal test with refused calls": (recording, redact) =>
    refusalTest(refusalsWith(String(recording.skipFields[0])), { redact }).text,
};

for (const [what, around] of Object.entries(MARKERS)) {
  for (const [output, textOf] of Object.entries(OUTPUTS)) {
    test(`${what} in every field of a recording stays text in the ${output} output`, () => {
      const texts = KINDS.flatMap((kind) =>
        [true, false].map((redact) =>
          textOf(recordingWith(around("leaked()"), kind), redact)
        )
      );

      assert.deepEqual(texts.flatMap(faultsIn).slice(0, 5), []);
    });
  }
}

test("the check of the TypeScript outputs finds a call that got out of a comment, a string or a template literal", () => {
  const leaking = [
    "// a\nleaked()",
    "// a\u2028leaked()",
    'const a = "";leaked();"";',
    `const a = \`\${leaked()}\`;`,
  ];

  assert.deepEqual(
    leaking.map((code) => faultsIn(code).length),
    [1, 1, 1, 1]
  );
  assert.deepEqual(
    faultsIn(
      `// leaked()\nconst a = \`leaked() \\\${leaked()}\` + "leaked()";`
    ),
    []
  );
});

// ---------- the bash script ----------

const missingTools = ["bash", "jq"].filter(
  (tool) => spawnSync(tool, ["--version"]).error !== undefined
);
const skip =
  missingTools.length > 0 ? `needs ${missingTools.join(", ")}` : false;

let folder = "";
before(() => {
  folder = mkdtempSync(nodePath.join(tmpdir(), "qadaddy-values-"));
});
after(() => rmSync(folder, { recursive: true, force: true }));

// Writes down its arguments, and answers as the recorded call with this number did.
const CURL = `#!/usr/bin/env bash
n=$(ls "$CALLS" | wc -l | tr -d ' ')
printf '%s\\0' "$@" > "$CALLS/$n"
cat "$ANSWERS/$n"
case " $* " in *'%{http_code}'*) printf '\\n200';; esac
`;
// The method is written in capitals, so the same marker can call LEAKED.
const LEAKED = '#!/usr/bin/env bash\necho x >> "$LEAKS"\n';

interface Run {
  status: number | null;
  stderr: string;
  leaks: boolean;
  methods: string[];
}

/** Runs the bash script of a recording, each secret of it set to `secret`. */
const runBash = (
  recording: Recording,
  redact: boolean,
  secret: string
): Run => {
  const own = mkdtempSync(nodePath.join(folder, "run-"));
  const at = (name: string): string => nodePath.join(own, name);
  for (const name of ["bin", "calls", "answers"]) {
    mkdirSync(at(name));
  }
  for (const [name, code] of [
    ["curl", CURL],
    ["leaked", LEAKED],
    ["LEAKED", LEAKED],
  ] as const) {
    writeFileSync(at(`bin/${name}`), code, { mode: 0o755 });
  }
  const { steps, activeLinks } = chainOf(recording);
  const sent = steps.filter(({ leftOut }) => leftOut === null);
  for (const [index, { responseBody }] of sent.entries()) {
    writeFileSync(at(`answers/${index}`), responseBody ?? "");
  }
  writeFileSync(at("chain.sh"), generateBash(steps, activeLinks, { redact }));
  const secrets = Object.fromEntries(
    requiredNames(buildPlan(steps, activeLinks, redact), redact).map((name) => [
      name,
      secret,
    ])
  );

  const { status, stderr } = spawnSync("bash", ["chain.sh"], {
    cwd: own,
    encoding: "utf-8",
    env: {
      ...process.env,
      ...secrets,
      PATH: `${at("bin")}${nodePath.delimiter}${process.env.PATH ?? ""}`,
      CALLS: at("calls"),
      ANSWERS: at("answers"),
      LEAKS: at("leaks"),
    },
  });

  const calls = readdirSync(at("calls"))
    .toSorted((a, b) => Number(a) - Number(b))
    .map((name) =>
      readFileSync(nodePath.join(at("calls"), name), "utf-8").split("\0")
    );
  return {
    status,
    stderr,
    leaks: existsSync(at("leaks")),
    methods: calls.map((args) => args[args.indexOf("-X") + 1] ?? ""),
  };
};

for (const [what, around] of Object.entries(MARKERS)) {
  test(
    `${what} in every field of a recording stays text in the bash script, and each call is sent with its method`,
    { skip },
    () => {
      const mark = around("leaked");
      const recording = recordingWith(mark, "whole");
      const methods = chainOf(recording)
        .steps.filter(({ leftOut }) => leftOut === null)
        .map(({ method }) => method);

      const runs = [true, false].map((redact) =>
        runBash(recording, redact, mark)
      );

      assert.deepEqual(
        runs.map(({ status, leaks }) => ({ status, leaks })),
        [
          { status: 0, leaks: false },
          { status: 0, leaks: false },
        ],
        runs.map(({ stderr }) => stderr).join("\n")
      );
      assert.deepEqual(
        runs.map((run) => run.methods),
        [methods, methods]
      );
    }
  );

  test(
    `${what} in every field stays text in a bash script that sends nothing`,
    { skip },
    () => {
      const runs = (["blocked", "left out"] as const).map((kind) =>
        runBash(recordingWith(around("leaked"), kind), true, "x")
      );

      assert.deepEqual(
        runs.map(({ leaks, methods }) => ({ leaks, methods })),
        [
          { leaks: false, methods: [] },
          { leaks: false, methods: [] },
        ]
      );
      assert.deepEqual(
        runs.map(({ status }) => status),
        [1, 0]
      );
    }
  );
}

test(
  "the stand-ins notice a command that got out of its quotes",
  { skip },
  () => {
    const own = mkdtempSync(nodePath.join(folder, "check-"));
    writeFileSync(nodePath.join(own, "leaked"), LEAKED, { mode: 0o755 });

    execFileSync("bash", ["-c", 'echo "$(leaked)"'], {
      env: {
        ...process.env,
        PATH: `${own}${nodePath.delimiter}${process.env.PATH ?? ""}`,
        LEAKS: nodePath.join(own, "leaks"),
      },
    });

    assert.equal(existsSync(nodePath.join(own, "leaks")), true);
  }
);

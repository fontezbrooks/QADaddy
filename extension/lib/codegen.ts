// Pure: turns steps + links (from correlate.ts) into a TypeScript script. bash.ts writes the bash script and playwright.ts the
// Playwright test, from the same plan. What plan.ts and bash.ts give is handed on here, so this file is the one to import from.

import {
  keepAnswer,
  keptAccess,
  scriptBody,
  scriptHelpers,
  scriptKeeps,
} from "./clean-up-code.ts";
import type { CodeCall } from "./clean-up-code.ts";
import { cleanUpIntro, planCleanUp } from "./clean-up-plan.ts";
import type { CleanUpPlan, PlannedCleanUp } from "./clean-up-plan.ts";
import { inputsOfHelper } from "./page-inputs.ts";
import {
  EMPTY,
  ENDING_COMMENT,
  ENDING_MESSAGE,
  JS_IDENTIFIER,
  NEW_IN_EACH_RUN,
  answerName,
  buildPlan,
  expiryComment,
  inComment,
  intro,
  jsAccess,
  label,
  nothingToReplay,
  pathKey,
  renewal,
  requiredNames,
  runCommand,
  runIntro,
} from "./plan.ts";
import { refusedAdvice, refusedSignIn } from "./sign-in.ts";
import type {
  Json,
  JsonBody,
  JsonPath,
  Link,
  LinkedHeader,
  NewValue,
  PartsBody,
  Plan,
  PlannedBase,
  PlannedBody,
  PlannedStep,
  PlanPart,
  Ref,
  SentStep,
  Step,
  TypedValue,
} from "./types.ts";

export { generateBash } from "./bash.ts";
export {
  ADDRESS_VARIABLE,
  EMPTY,
  JS_IDENTIFIER,
  LOWEST_NODE,
  PASSWORD_FIELD,
  PLAIN_SEGMENT,
  PREFIX,
  SECRET_FIELD,
  SECRET_HEADER,
  blockerAdvice,
  blockers,
  buildPlan,
  cookieNote,
  fieldKey,
  fieldVariable,
  hardCoded,
  howToRun,
  inComment,
  intro,
  isHardCodedHeader,
  jsAccess,
  label,
  nothingToReplay,
  numbered,
  optionalAccess,
  pathKey,
  piecesOf,
  planBody,
  renewal,
  requestFields,
  requiredNames,
  runCommand,
  runFile,
  runIntro,
  secretFields,
  stepRefs,
} from "./plan.ts";

const jsKey = (key: string): string =>
  JS_IDENTIFIER.test(key) ? key : JSON.stringify(key);

const tsRef = (ref: Ref, plan: Plan): string => {
  const expression = ref.kept
    ? keptAccess(ref.kept)
    : `${answerName(plan, ref.step)}${jsAccess(ref.path)}`;
  if (ref.cast === "number") {
    return `Number(${expression})`;
  }
  if (ref.cast === "string") {
    return `String(${expression})`;
  }
  return expression;
};

const partValue = (part: Exclude<PlanPart, string>, plan: Plan): string => {
  if (part.isEnding) {
    return part.variable ?? plan.ending;
  }
  return part.secret === undefined ? tsRef(part, plan) : part.secret;
};

/** A text for a template literal. Line ends are written as \r\n: a real one in a template literal becomes \n. */
const templateText = (text: string): string =>
  JSON.stringify(text)
    .slice(1, -1)
    .replaceAll(/`|\$\{/gu, "\\$&");

const tsValue = (
  value: Json,
  path: JsonPath,
  body: JsonBody,
  plan: Plan
): string => {
  const ref = body.refs.get(pathKey(path));
  if (ref) {
    return tsRef(ref, plan);
  }
  const secret = body.secrets.get(pathKey(path));
  if (secret !== undefined) {
    return secret;
  }
  const pieces = body.endings.get(pathKey(path));
  if (pieces) {
    const text = pieces.map((piece) =>
      typeof piece === "string"
        ? templateText(piece)
        : `\${${partValue(piece, plan)}}`
    );
    return `\`${text.join("")}\``;
  }
  if (Array.isArray(value)) {
    return `[${value.map((item, index) => tsValue(item, [...path, index], body, plan)).join(", ")}]`;
  }
  if (value !== null && typeof value === "object") {
    const fields = Object.entries(value).map(
      ([key, item]) =>
        `${jsKey(key)}: ${tsValue(item, [...path, key], body, plan)}`
    );
    return fields.length > 0 ? `{ ${fields.join(", ")} }` : "{}";
  }
  return JSON.stringify(value);
};

export const escapeTemplate = (text: string): string =>
  text.replaceAll(/[\\`]|\$\{/gu, "\\$&");

// A form or multipart body as a template literal.
const tsParts = (body: PartsBody, plan: Plan): string => {
  const text = body.parts.map((part) => {
    if (typeof part === "string") {
      return templateText(part);
    }
    const value = partValue(part, plan);
    return `\${${body.encoded && !part.isEnding ? `encodeURIComponent(${value})` : value}}`;
  });
  return `\`${text.join("")}\``;
};

// An address, or a part of it, as the text of a template literal. A secret, and a linked value that needs it, is percent-encoded.
const tsAddress = (parts: PlanPart[], plan: Plan): string =>
  parts
    .map((part) => {
      if (typeof part === "string") {
        return escapeTemplate(part);
      }
      const value = partValue(part, plan);
      return `\${${part.secret || part.encoded ? `encodeURIComponent(${value})` : value}}`;
    })
    .join("");

/** The URL of a step as a template literal. */
export const tsUrl = (step: SentStep, plan: Plan): string =>
  `\`\${${step.base}}${tsAddress(step.url, plan)}\``;

/** A template literal that names a call of the clean-up with the id of this run. A secret in its path is named by its variable. */
export const tsWhat = ({ number, path }: PlannedCleanUp, plan: Plan): string =>
  `\`step ${number}, DELETE ${tsAddress(
    path.map((part) =>
      typeof part !== "string" && part.secret !== undefined
        ? `{${part.secret}}`
        : part
    ),
    plan
  )}\``;

/** The headers of a step as an object literal. `asText` wraps a linked value that is a whole header, for a client that takes text only. */
export const tsHeaders = (
  step: Pick<SentStep, "headers">,
  plan: Plan,
  asText = (expression: string): string => expression
): string => {
  const linked = ({ ref, prefix }: LinkedHeader): string =>
    prefix === ""
      ? asText(tsRef(ref, plan))
      : `\`${escapeTemplate(prefix)}\${${tsRef(ref, plan)}}\``;
  const headers = step.headers.map(
    (header) =>
      `${jsKey(header.name)}: ${header.ref ? linked(header) : (header.newValue?.name ?? header.secret ?? header.base ?? JSON.stringify(header.value))}`
  );
  return headers.length > 0 ? `{ ${headers.join(", ")} }` : "{}";
};

/** The code that makes a new value. */
export const tsNewValue = ({ isQuoted }: NewValue): string =>
  isQuoted ? `\`"\${crypto.randomUUID()}"\`` : "crypto.randomUUID()";
/** A `const` for each value that is new in each run. It belongs into the function that sends the calls, which can run more than once. */
export const tsNewValues = ({ newValues }: Plan): string[] =>
  newValues.length === 0
    ? []
    : [
        `// ${NEW_IN_EACH_RUN}`,
        ...newValues.map(
          (value) => `const ${value.name} = ${tsNewValue(value)};`
        ),
      ];
// Of a UUID. A person has to find the records of a run again, so it is short.
const ENDING_CHARS = 6;
/** A `const` for the ending of this run, and the line that prints it with `print`, if any. It belongs to the same place. `chars` is how long it is. */
export const tsEnding = (
  { ending }: Plan,
  print?: string,
  chars = ENDING_CHARS
): string[] =>
  ending === ""
    ? []
    : [
        `// ${ENDING_COMMENT}`,
        `const ${ending} = \`qadaddy-\${crypto.randomUUID().slice(0, ${chars})}\`;`,
        ...(print === undefined
          ? []
          : [`${print}(\`${ENDING_MESSAGE} \${${ending}}.\`);`]),
      ];

/** The body of a step: a string, or a literal of the JSON value. */
export const tsBody = (body: PlannedBody, plan: Plan): string => {
  if (body.raw !== undefined) {
    return JSON.stringify(body.raw);
  }
  return body.parts ? tsParts(body, plan) : tsValue(body.json, [], body, plan);
};

const tsStep = (
  step: PlannedStep,
  index: number,
  plan: Plan,
  cleaning: CleanUpPlan
): string[] => {
  if (cleaning.isMoved(index)) {
    return [];
  }
  if (step.leftOut !== undefined) {
    return [
      `  // ${inComment(step.leftOut)}`,
      `  console.error(${JSON.stringify(step.leftOut)});`,
    ];
  }
  const isSeen = cleaning.keptAt(index).some(({ value }) => value.isMade);
  const body = step.body === null ? [] : [tsBody(step.body, plan)];
  const args = [
    JSON.stringify(step.method),
    tsUrl(step, plan),
    tsHeaders(step, plan),
    ...(isSeen ? [body[0] ?? "undefined", "seen"] : body),
    // A page load that a later step reads a form of: what finds that form, see inputsOf().
    ...(step.forms === undefined
      ? []
      : [
          ...(body.length === 0 ? ["undefined"] : []),
          JSON.stringify(step.forms),
        ]),
  ];
  return [
    `  // ${index + 1}. ${inComment(label(step, plan))}`,
    ...step.notSent.map((line) => `  // ${inComment(line)}`),
    `  const ${step.name} = await ${step.isPageLoad ? "load" : "call"}(${args.join(", ")})${step.name === plan.signIn?.name ? ".catch(refusedSignIn)" : ""};`,
    ...scriptKeeps(cleaning, index, step.name),
  ];
};

const tsCleanUpCall = (
  planned: PlannedCleanUp,
  plan: Plan,
  cleaning: CleanUpPlan
): CodeCall => {
  const { step, number, title } = planned;
  const keep = keepAnswer(cleaning, planned);
  const noBody = keep.length > 0 ? ["undefined"] : [];
  const args = [
    tsWhat(planned, plan),
    tsUrl(step, plan),
    tsHeaders(step, plan),
    ...(step.body === null ? noBody : [tsBody(step.body, plan)]),
    ...keep,
  ];
  return {
    planned,
    lines: [
      `// ${number}. ${inComment(title)}`,
      `left.push(...await remove(${args.join(", ")}));`,
    ],
  };
};

/** A `const` for each base URL and each secret, read from `env`. `missing` comes from tsMissing. */
export const tsVariables = (
  plan: Plan,
  redact: boolean,
  env = "process.env"
): string[] => [
  ...plan.bases.map(
    ({ name, origin }) =>
      `const ${name} = ${env}.${name} ?? ${JSON.stringify(origin)};`
  ),
  ...plan.secrets.map(
    ({ name, value, optional }) =>
      `const ${name} = ${env}.${name} ?? ${redact && !optional ? `missing(${JSON.stringify(name)})` : JSON.stringify(value)};${expiryComment(name, plan, "//")}`
  ),
];

export const tsMissing = (plan: Plan, redact: boolean): string[] =>
  requiredNames(plan, redact).length > 0
    ? [
        "function missing(name: string): never {",
        `  throw new Error(\`Set the \${name} environment variable (its recorded value was redacted).\`);`,
        "}",
        "",
      ]
    : [];

// The cookie jar of the TypeScript script. ponytail: it knows name, value, Path, Expires and Max-Age.
// Domain, Secure and SameSite are not read (a jar belongs to one origin), and a cookie set on a
// redirect is not seen, because fetch follows the redirect itself.
const tsJar = (jars: PlannedBase[]): string[] => [
  "// Cookies the server sets are kept here for this run only, one jar per origin. A cookie is sent back only to the origin that set it.",
  "type Cookie = { name: string; value: string; path: string; expires: number };",
  `const jars = new Map<string, Map<string, Cookie>>([${jars.map(({ name }) => name).join(", ")}].map((base) => [new URL(base).origin, new Map()]));`,
  "",
  "// The Cookie header for a request: the cookies of its origin that have not expired and whose path covers the URL.",
  "function cookiesFor(url: URL): string {",
  `  const covers = (path: string) => url.pathname === path || url.pathname.startsWith(path.endsWith('/') ? path : \`\${path}/\`);`,
  "  return [...(jars.get(url.origin)?.values() ?? [])]",
  "    .filter(({ path, expires }) => expires > Date.now() && covers(path))",
  "    .sort((a, b) => b.path.length - a.path.length) // the longest path first, as a browser sends them",
  `    .map(({ name, value }) => \`\${name}=\${value}\`)`,
  "    .join('; ');",
  "}",
  "",
  "// Stores the Set-Cookie lines of a response. A cookie with Max-Age=0 or a past Expires is deleted.",
  "function keepCookies(url: URL, lines: string[]): void {",
  "  const jar = jars.get(url.origin);",
  "  if (jar === undefined) return;",
  "  for (const line of lines) {",
  "    const [pair, ...attributes] = line.split(';').map((part) => part.trim());",
  "    const equals = pair.indexOf('=');",
  "    if (equals < 1) continue;",
  `    const attribute = (wanted: string) => attributes.find((item) => item.toLowerCase().startsWith(\`\${wanted}=\`))?.slice(wanted.length + 1);`,
  "    const maxAge = Number(attribute('max-age'));",
  "    const expires = Number.isNaN(maxAge) ? Date.parse(attribute('expires') ?? '') : Date.now() + maxAge * 1000;",
  "    const given = attribute('path');",
  "    const path = given?.startsWith('/') ? given : url.pathname.slice(0, url.pathname.lastIndexOf('/')) || '/';",
  "    const name = pair.slice(0, equals);",
  `    if (expires <= Date.now()) jar.delete(\`\${name} \${path}\`);`,
  `    else jar.set(\`\${name} \${path}\`, { name, value: pair.slice(equals + 1), path, expires: Number.isNaN(expires) ? Infinity : expires });`,
  "  }",
  "}",
  "",
];

// Reads the expiry of the token a request really sent: it may be a newer one than the recorded one.
const tsExpiry = (plan: Plan, redact: boolean): string[] => [
  "// Why the server may have refused a request: a token it sent has expired. Empty when none has. The token itself is not shown.",
  "function expiredToken(headers: Record<string, string>): string {",
  "  const tokens = [",
  ...plan.expiring.map(
    (token) =>
      `    { name: ${JSON.stringify(token.name)}, value: ${token.name}, renewal: ${JSON.stringify(renewal("typescript", plan, redact, token))} },`
  ),
  "  ];",
  "  return tokens.filter(({ value }) => Object.values(headers).includes(value)).map(({ name, value, renewal }) => {",
  "    try {",
  "      const { exp } = JSON.parse(atob(value.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));",
  "      if (typeof exp !== 'number' || exp <= 0 || exp * 1000 > Date.now()) return '';",
  `      return \`\\nThe token in \${name} expired at \${new Date(exp * 1000).toISOString().replace(/\\.\\d+/, '')}. \${renewal}\`;`,
  "    } catch {",
  "      return ''; // not a token that says when it expires",
  "    }",
  "  }).join('');",
  "}",
  "",
];

// A page load as the browser sent it, for a sign-in form that reloads the page: see tsStep. Only in a script that has one.
const tsLoad = (plan: Plan, hasJars: boolean): string[] => [
  "// Sends a page load as the browser did. Its redirect is its answer and is not followed: the browser asked for the next page itself.",
  "// Returns the fields of the forms of the page, so that a later step sends what a form holds. Throws on an HTTP error so the chain stops there.",
  "async function load(method: string, url: string, headers: Record<string, string>, body?: string, found?: Parameters<typeof inputsOf>[1]): Promise<Record<string, string>> {",
  ...(hasJars
    ? [
        "  const target = new URL(url);",
        "  const cookie = cookiesFor(target);",
        "  const response = await fetch(url, { method, headers: cookie === '' ? headers : { ...headers, Cookie: cookie }, body, redirect: 'manual' });",
        "  keepCookies(target, response.headers.getSetCookie());",
      ]
    : [
        "  const response = await fetch(url, { method, headers, body, redirect: 'manual' });",
      ]),
  "  const text = await response.text();",
  `  if (response.status >= 400) throw Object.assign(new Error(\`\${method} \${${plan.hasUrlSecret ? "url.split('?')[0]" : "url"}} failed with \${response.status}: \${text}\`), { status: response.status });`,
  "  return inputsOf(text, found);",
  "}",
  "",
  ...inputsOfHelper(true),
  "",
];

// Turns the refusal of the step that signs in into words: the step, the status and the variable of the password, never a value.
const tsSignIn = ({ signIn }: Plan): string[] =>
  signIn === null
    ? []
    : [
        "// Says why the sign-in failed when the server refused it. The script stops there either way.",
        "function refusedSignIn(error: { status?: number }): never {",
        "  if (error.status === 401 || error.status === 403) {",
        `    throw new Error(\`${refusedSignIn(signIn.number)} \${error.status}. \` + ${JSON.stringify(refusedAdvice(signIn.passwords))}, { cause: error });`,
        "  }",
        "  throw error;",
        "}",
        "",
      ];

/** A TypeScript script exporting `runChain()`. With `redact` (the default) the values of secret headers, query parameters, JSON body fields and form fields are left out. `cleanUp` are the indexes of the steps that run as clean-up, see clean-up.ts. */
export const generateTypeScript = (
  steps: Step[],
  links: Link[],
  {
    redact = true,
    typed,
    cleanUp = [],
  }: { redact?: boolean; typed?: TypedValue[]; cleanUp?: number[] } = {}
): string => {
  if (steps.length === 0) {
    return `// ${EMPTY}\n`;
  }
  const plan = buildPlan(steps, links, redact, typed);
  if (plan.sent.length === 0) {
    return nothingToReplay(plan, "//");
  }
  const cleaning = planCleanUp(plan, steps, links, cleanUp);
  const cleans = cleaning.calls.length > 0;
  const expires = plan.expiring.length > 0;
  const jars = plan.bases.filter(({ jar }) => jar !== null);
  const inChain = plan.steps.filter((_step, index) => !cleaning.isMoved(index));
  const hidden = inChain
    .filter((step) => step.hidden !== null)
    .map((step) => `${step.name}: 'Not printed: ${step.hidden}.'`);
  const chain = plan.steps.flatMap((step, index) =>
    tsStep(step, index, plan, cleaning)
  );
  const names = inChain
    .filter(({ leftOut }) => leftOut === undefined)
    .map(({ name }) => name);
  const result = `  return { ${names.join(", ")} };`;
  return [
    ...[...intro(plan), ...cleanUpIntro(cleaning)].map((line) => `// ${line}`),
    `// ${runIntro("typescript")}  ${runCommand("typescript", plan, redact)}`,
    "// Do not run it with npx ts-node: that fails with TypeScript 7 before the script starts.",
    "declare const process: { env: Record<string, string | undefined>; exitCode?: number };",
    "",
    ...(plan.blocked.length > 0
      ? [
          "// The script stops here, before it sends anything.",
          `throw new Error(${JSON.stringify(plan.blocked.join("\n"))});`,
          "",
        ]
      : []),
    ...tsVariables(plan, redact),
    "",
    ...tsMissing(plan, redact),
    ...(jars.length > 0 ? tsJar(jars) : []),
    ...(expires ? tsExpiry(plan, redact) : []),
    "// Sends one request and returns the parsed response. Throws on an HTTP error so the chain stops there.",
    `async function call(method: string, url: string, headers: Record<string, string>, body?: unknown${cleans ? ", seen = { status: 0 }" : ""}): Promise<any> {`,
    "  const payload = body === undefined || typeof body === 'string' ? body : JSON.stringify(body);",
    ...(jars.length > 0
      ? [
          "  const target = new URL(url);",
          "  const cookie = cookiesFor(target);",
          "  const response = await fetch(url, { method, headers: cookie === '' ? headers : { ...headers, Cookie: cookie }, body: payload });",
          "  // After a redirect the cookies belong to the URL that answered, which may be another origin.",
          "  keepCookies(new URL(response.url || url), response.headers.getSetCookie());",
        ]
      : [
          "  const response = await fetch(url, { method, headers, body: payload });",
        ]),
    ...(cleans ? ["  seen.status = response.status;"] : []),
    "  const text = await response.text();",
    `  if (!response.ok) ${plan.signIn === null ? "throw new Error(" : "throw Object.assign(new Error("}\`\${method} \${${plan.hasUrlSecret ? "url.split('?')[0]" : "url"}} failed with \${response.status}: \${text}${expires ? `\${[401, 403].includes(response.status) ? expiredToken(headers) : ''}` : ""}\`${plan.signIn === null ? ")" : "), { status: response.status })"};`,
    "  try {",
    "    return JSON.parse(text);",
    "  } catch {",
    "    return text;",
    "  }",
    "}",
    "",
    ...(plan.sent.some(({ isPageLoad }) => isPageLoad)
      ? tsLoad(plan, jars.length > 0)
      : []),
    ...tsSignIn(plan),
    ...(cleans ? scriptHelpers(cleaning) : []),
    "export async function runChain() {",
    ...[...tsEnding(plan, "console.error"), ...tsNewValues(plan)].map(
      (line) => `  ${line}`
    ),
    ...(cleans
      ? scriptBody(
          cleaning,
          cleaning.calls.map((planned) =>
            tsCleanUpCall(planned, plan, cleaning)
          ),
          { steps: chain, result }
        )
      : [...chain, result]),
    "}",
    "",
    "// Runs the chain when this file is executed. Delete this block to import runChain() from other code.",
    "runChain().then(",
    `  (results) => console.log(JSON.stringify(${hidden.length > 0 ? `{ ...results, ${hidden.join(", ")} }` : "results"}, null, 2)),`,
    "  (error) => {",
    "    console.error(error);",
    "    process.exitCode = 1;",
    "  },",
    ");",
    "",
  ].join("\n");
};

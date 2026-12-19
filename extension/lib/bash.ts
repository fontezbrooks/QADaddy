// Pure: turns steps + links (from correlate.ts) into a bash script.

import { expected } from "./correlate.ts";
import {
  EMPTY,
  ENDING_COMMENT,
  ENDING_MESSAGE,
  NEW_IN_EACH_RUN,
  RUN,
  buildPlan,
  expiryComment,
  inComment,
  intro,
  label,
  nothingToReplay,
  pathKey,
  renewal,
  stepRefs,
} from "./plan.ts";
import type {
  Json,
  JsonPath,
  Link,
  Plan,
  PlannedBody,
  PlannedStep,
  Ref,
  Step,
  TypedValue,
} from "./types.ts";

const JQ_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/u;

export const shellQuote = (text: string): string =>
  `'${text.replaceAll("'", "'\\''")}'`;
// A plain word, such as GET, stays as it is.
const shellWord = (text: string): string =>
  /^[\w-]+$/u.test(text) ? text : shellQuote(text);
const escapeDoubleQuoted = (text: string): string =>
  text.replaceAll(/[\\"$`]/gu, "\\$&");

// ponytail: names come from the JSON path, so "a-b" and "a_b" under one parent would collide.
const bashVar = (ref: Ref): string =>
  `R${ref.step + 1}_${ref.path
    .join("_")
    .toUpperCase()
    .replaceAll(/[^A-Z0-9]+/gu, "_")}`;

const jqPath = (path: JsonPath): string => {
  const text = path
    .map((key) =>
      typeof key === "string" && JQ_IDENTIFIER.test(key)
        ? `.${key}`
        : `[${JSON.stringify(key)}]`
    )
    .join("");
  return text.startsWith(".") ? text : `.${text}`;
};

/** What jq puts at a place of the body: the text in double quotes. */
interface Filling {
  text: string;
  asNumber: boolean;
}

// The body with every linked value and secret blanked, so no recorded id or secret is left in the script.
const blank = (
  value: Json,
  path: JsonPath,
  filled: Map<string, Filling>
): Json => {
  if (filled.has(pathKey(path))) {
    return null;
  }
  if (Array.isArray(value)) {
    return value.map((item, index) => blank(item, [...path, index], filled));
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        blank(item, [...path, key], filled),
      ])
    );
  }
  return value;
};

const bashBody = (
  body: PlannedBody | null,
  { ending }: Plan
): {
  setup: string[];
  arg: string[];
} => {
  if (body === null) {
    return { setup: [], arg: [] };
  }
  if (body.raw !== undefined) {
    return { setup: [], arg: [`--data-raw ${shellQuote(body.raw)}`] };
  }
  if (body.parts) {
    const text = body.parts.map((part) => {
      if (typeof part === "string") {
        return escapeDoubleQuoted(part);
      }
      if (part.isEnding) {
        return `\${${ending}}`;
      }
      const variable = `\${${part.secret === undefined ? bashVar(part) : part.secret}}`;
      return body.encoded ? `$(urlencode "${variable}")` : variable;
    });
    return { setup: [], arg: [`--data-raw "${text.join("")}"`] };
  }
  // Each value jq puts into the body: linked values first, then secrets and texts with an ending.
  const filled = new Map([
    ...[...body.refs].map(([key, ref]): [key: string, filling: Filling] => [
      key,
      { text: `$${bashVar(ref)}`, asNumber: ref.asNumber },
    ]),
    ...[...body.secrets].map(
      ([key, variable]): [key: string, filling: Filling] => [
        key,
        { text: `$${variable}`, asNumber: false },
      ]
    ),
    ...[...body.endings].map(
      ([key, pieces]): [key: string, filling: Filling] => [
        key,
        {
          text: pieces
            .map((piece) =>
              typeof piece === "string"
                ? escapeDoubleQuoted(piece)
                : `\${${ending}}`
            )
            .join(""),
          asNumber: false,
        },
      ]
    ),
  ]);
  const template = shellQuote(JSON.stringify(blank(body.json, [], filled)));
  if (filled.size === 0) {
    return { setup: [], arg: [`--data-raw ${template}`] };
  }
  const values = [...filled];
  const args = values.map(
    ([, { text }], index) => `--arg v${index + 1} "${text}"`
  );
  const filter = values.map(
    ([key, { asNumber }], index) =>
      `setpath(${key}; ${asNumber ? `($v${index + 1}|tonumber)` : `$v${index + 1}`})`
  );
  return {
    setup: [
      `BODY=$(jq -c ${args.join(" ")} ${shellQuote(filter.join(" | "))} <<<${template})`,
    ],
    arg: ['--data-raw "$BODY"'],
  };
};

const bashStep = (
  step: PlannedStep,
  index: number,
  plan: Plan,
  extracted: Ref[]
): string[] => {
  if (step.leftOut !== undefined) {
    return [
      "",
      `# ${inComment(step.leftOut)}`,
      `echo ${shellQuote(step.leftOut)} >&2`,
    ];
  }
  const url = step.url
    .map((part) => {
      if (typeof part === "string") {
        return escapeDoubleQuoted(part);
      }
      if (part.secret !== undefined) {
        return `$(urlencode "$${part.secret}")`;
      }
      if (part.isEnding) {
        return `\${${plan.ending}}`;
      }
      return part.encoded
        ? `$(urlencode "\${${bashVar(part)}}")`
        : `\${${bashVar(part)}}`;
    })
    .join("");
  const headers = step.headers.map(
    ({ name, value, secret, base, newValue, ref, prefix }) => {
      if (ref) {
        return `-H "${escapeDoubleQuoted(`${name}: ${prefix}`)}\${${bashVar(ref)}}"`;
      }
      if (newValue) {
        return `-H "${escapeDoubleQuoted(name)}: $${newValue.name}"`;
      }
      return secret || base
        ? `-H "${escapeDoubleQuoted(name)}: ${secret ? `$${secret}` : `\${${base}}`}"`
        : `-H ${shellQuote(`${name}: ${value}`)}`;
    }
  );
  const body = bashBody(step.body, plan);
  const jar = step.jar ? [`-b "$${step.jar}" -c "$${step.jar}"`] : [];
  const curlArgs = [
    `-X ${shellWord(step.method)} "\${${step.base}}${url}"`,
    ...jar,
    ...headers,
    ...body.arg,
  ];
  return [
    "",
    `echo ${shellQuote(`${index + 1}. ${label(step, plan)}`)} >&2`,
    ...step.notSent.map((line) => `# ${inComment(line)}`),
    ...body.setup,
    `R${index + 1}=$(call ${curlArgs.join(" \\\n  ")})`,
    ...extracted.map(
      (ref) =>
        `${bashVar(ref)}=$(jq -er ${shellQuote(jqPath(ref.path))} <<<"$R${index + 1}")`
    ),
  ];
};

// `call` of a bash script whose recorded token has an expiry: it needs the status, so curl writes that on a last line.
const bashExpiringCall = (plan: Plan, redact: boolean): string[] => [
  "call() {",
  "  local out status arg",
  `  out=$(curl -sS --fail-with-body -w '\\n%{http_code}' "$@") || {`,
  `    status=\${out##*$'\\n'}`,
  `    echo "Request failed: \${out%$'\\n'*}" >&2`,
  "    if [[ $status == 401 || $status == 403 ]]; then",
  '      for arg in "$@"; do',
  ...plan.expiring.map(
    (token) =>
      `        if [[ $arg == *": $${token.name}" ]]; then say_expired ${token.name} "$${token.name}" ${shellQuote(renewal("bash", plan, redact, token))}; fi`
  ),
  "      done",
  "    fi",
  "    exit 1",
  "  }",
  `  printf '%s\\n' "\${out%$'\\n'*}"`,
  "}",
  "",
  "# Says that the token a refused request sent has expired. Silent when it has not. The token itself is not shown.",
  "say_expired() {",
  "  local at",
  '  at=$(jq -rn --arg token "$2" \'$token | split(".")[1] | gsub("-"; "+") | gsub("_"; "/") | . + "==="[:(4 - length % 4) % 4] | @base64d | fromjson | .exp',
  '    | select(type == "number" and . > 0 and . <= now) | floor | todate\' 2>/dev/null) || return 0 # not a token that says when it expires',
  '  if [[ -n $at ]]; then echo "The token in $1 expired at $at. $3" >&2; fi',
  "}",
];

// od and /dev/urandom are on every Mac and every Linux, and uuidgen is not.
const bashNewValues = (plan: Plan): string[] => [
  "# Makes a UUID.",
  `new_uuid() { od -An -N16 -tx1 /dev/urandom | tr -d ' \\n' | sed -E 's/^(.{8})(.{4}).(.{3}).(.{3})(.{12})$/\\1-\\2-4\\3-8\\4-\\5/'; }`,
  `# ${NEW_IN_EACH_RUN}`,
  ...plan.newValues.map(
    ({ name, isQuoted }) =>
      `${name}=${isQuoted ? '\\"$(new_uuid)\\"' : "$(new_uuid)"}`
  ),
];

const bashEnding = ({ ending }: Plan): string[] => [
  `# ${ENDING_COMMENT}`,
  `${ending}=qadaddy-$(od -An -N3 -tx1 /dev/urandom | tr -d ' \\n')`,
  `echo "${ENDING_MESSAGE} \${${ending}}." >&2`,
];

/** A bash script using curl and jq. With `redact` (the default) the values of secret headers, query parameters, JSON body fields and form fields are left out. */
export const generateBash = (
  steps: Step[],
  links: Link[],
  { redact = true, typed }: { redact?: boolean; typed?: TypedValue[] } = {}
): string => {
  if (steps.length === 0) {
    return `# ${EMPTY}\n`;
  }
  const plan = buildPlan(steps, links, redact, typed);
  if (plan.sent.length === 0) {
    return nothingToReplay(plan, "#");
  }
  const refs = [
    ...new Map(
      plan.steps.flatMap(stepRefs).map((ref) => [bashVar(ref), ref])
    ).values(),
  ];
  const jars = plan.bases.flatMap(({ jar }) => jar ?? []);
  const lastStep = expected(plan.sent.at(-1), "a step that is sent");
  const last = plan.steps.indexOf(lastStep) + 1;
  return [
    "#!/usr/bin/env bash",
    ...intro(plan).map((line) => `# ${line}`),
    `# Needs ${RUN.bash.needs}.`,
    "set -euo pipefail",
    "",
    ...(plan.blocked.length > 0
      ? [
          "# The script stops here, before it sends anything.",
          ...plan.blocked.map((line) => `echo ${shellQuote(line)} >&2`),
          "exit 1",
          "",
        ]
      : []),
    ...plan.bases.map(
      ({ name, origin }) => `${name}=\${${name}:-${shellQuote(origin)}}`
    ),
    ...plan.secrets.map(({ name, value, optional }) =>
      redact && !optional
        ? `${name}=\${${name}:?Set ${name} (its recorded value was redacted)}${expiryComment(name, plan, "#")}`
        : `${name}=\${${name}:-${shellQuote(value)}}${expiryComment(name, plan, "#")}`
    ),
    "",
    ...(jars.length > 0
      ? [
          "# Cookies the server sets are kept in a private folder, one file per origin, and deleted when the script ends.",
          "JAR_DIR=$(mktemp -d)",
          `trap 'rm -rf "$JAR_DIR"' EXIT`,
          ...jars.map(({ name, file }) => `${name}="$JAR_DIR/${file}"`),
          "",
        ]
      : []),
    "# Sends one request and prints the response body. Stops the script on an HTTP error.",
    ...(plan.expiring.length > 0
      ? bashExpiringCall(plan, redact)
      : [
          "call() {",
          "  local out",
          '  out=$(curl -sS --fail-with-body "$@") || { echo "Request failed: $out" >&2; exit 1; }',
          "  printf '%s\\n' \"$out\"",
          "}",
        ]),
    ...(plan.needsUrlencode
      ? [
          "",
          "# Percent-encodes a value for use in a URL.",
          "urlencode() { jq -rn --arg v \"$1\" '$v|@uri'; }",
        ]
      : []),
    ...(plan.newValues.length > 0 ? ["", ...bashNewValues(plan)] : []),
    ...(plan.ending === "" ? [] : ["", ...bashEnding(plan)]),
    ...plan.steps.flatMap((step, index) =>
      bashStep(
        step,
        index,
        plan,
        refs.filter((ref) => ref.step === index)
      )
    ),
    "",
    lastStep.hidden === null
      ? `printf '%s\\n' "$R${last}"`
      : `echo ${shellQuote(`The response of step ${last} is not printed: ${lastStep.hidden}.`)} >&2`,
    "",
  ].join("\n");
};

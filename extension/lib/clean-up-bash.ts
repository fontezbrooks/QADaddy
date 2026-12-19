// Pure: the clean-up of a bash script, as text. bash.ts writes the calls themselves, and clean-up-plan.ts says what they need.

import { UNSURE } from "./clean-up-plan.ts";
import type { CleanUpPlan, PlannedCleanUp } from "./clean-up-plan.ts";
import { encodedVar, escapeDoubleQuoted, jqPath, shellQuote } from "./shell.ts";
import type { KeptValue } from "./types.ts";

/** The option with which `call` writes down the status of an answer. */
export const HEAD_OPTION = '-D "$HEAD_FILE" ';
/** A request as curl sends it: the lines that make its body, and the arguments. */
export interface BashCall {
  setup: string[];
  args: string[];
}

const variable = ({ number }: KeptValue): string => `KEPT_${number}`;

/** The lines after a step that keep what the clean-up needs from its answer. */
export const bashKeeps = (cleaning: CleanUpPlan, index: number): string[] =>
  cleaning
    .keptAt(index)
    .map(
      ({ value, path }) =>
        `${value.isMade ? "keep_id" : "keep_value"} ${variable(value)} "$R${index + 1}" ${shellQuote(jqPath(path))}`
    );

const pathOf = ({ path }: PlannedCleanUp, ending: string): string =>
  path
    .map((part) => {
      if (typeof part === "string") {
        return escapeDoubleQuoted(part);
      }
      if (part.isEnding) {
        return `\${${ending}}`;
      }
      return part.secret === undefined ? encodedVar(part) : `{${part.secret}}`;
    })
    .join("");

const callLines = (
  planned: PlannedCleanUp,
  { setup, args }: BashCall,
  ending: string
): string[] => {
  const { number, title, id, needs } = planned;
  const areThere = needs.map((value) => `-n \${${variable(value)}-}`);
  const unsure = `not_deleted ${shellQuote(`step ${number}, ${title}: ${UNSURE}`)}`;
  const remove = `remove "step ${number}, DELETE ${pathOf(planned, ending)}" \\\n      ${args.join(" \\\n      ")}`;
  return [
    `  if [[ ${areThere.join(" && ")} ]]; then`,
    `    echo ${shellQuote(`${number}. ${title}`)} >&2`,
    `    ${[...setup, remove].join(" && ")}${setup.length > 0 ? ` || ${unsure}` : ""}`,
    `  elif [[ -n \${${variable(id)}+x} ]]; then`,
    `    ${unsure}`,
    "  fi",
  ];
};

// The exit codes are the ones that bash itself gives. A second signal does not stop the clean-up.
const onSignal = (signal: string, code: number): string =>
  `trap 'trap "" INT TERM HUP; exit ${code}' ${signal}`;

const KEEP_ID = [
  '# keep_id NAME ANSWER PATH. Only from a "201 Created", and only a text or a whole number that can stand in an address.',
  "keep_id() {",
  '  local id="" url="" head',
  `  head=$(LC_ALL=C grep '^HTTP/' "$HEAD_FILE" | tail -n 1) || head=""`,
  "  if [[ $head =~ ^HTTP/[0-9.]+\\ 201([^0-9]|$) ]]; then",
  `    id=$(jq -er "try ($3) catch null"' | select(`,
  String.raw`      if type == "string" then test("^\\.{0,2}$|[\\p{Cc}\\x{FFFD}]") | not`,
  `      else type == "number" and . == floor and . > 0 and . <= 9007199254740991 end)' <<<"$2" 2>/dev/null) || id=""`,
  `    url=$(jq -rn --arg v "$id" '$v|@uri') || url=""`,
  "  fi",
  '  if [[ -z $url ]]; then id=""; fi',
  `  printf -v "$1" '%s' "$id"`,
  `  printf -v "$1_URL" '%s' "$url"`,
  "}",
];
const KEEP_VALUE = [
  "# keep_value NAME ANSWER PATH. The newest value wins.",
  "keep_value() {",
  "  local value",
  `  value=$(jq -er "try ($3) catch null"' | select((type == "string" and . != "") or type == "number")' <<<"$2" 2>/dev/null) || return 0`,
  `  printf -v "$1" '%s' "$value"`,
  "}",
];
const REMOVE = [
  "not_deleted() {",
  "  LEFT=1",
  '  echo "Not deleted: $1." >&2',
  "}",
  "# remove WHAT, then what curl needs. The answer of the server is not shown: it can hold a secret.",
  "remove() {",
  "  local what=$1 status",
  "  shift",
  `  status=$(curl -sS --max-time 30 -o /dev/null -w '%{http_code}' "$@")`,
  '  if [[ -z $status || $status == 000 ]]; then status="no answer"; fi',
  '  if [[ $status != 2?? ]]; then not_deleted "$what, got $status"; fi',
  "}",
];

/**
 * The functions of the clean-up, and the one trap that runs it and deletes the files of the script. `calls` are the planned calls
 * as curl sends them, `ending` is the variable with the ending of the run, and `hasJars` is true when there is a folder of cookies.
 */
export const bashCleanUp = (
  cleaning: CleanUpPlan,
  calls: BashCall[],
  { ending, hasJars }: { ending: string; hasJars: boolean }
): string[] => {
  const ids = cleaning.kept.filter(({ isMade }) => isMade).map(variable);
  const others = cleaning.kept.filter(({ isMade }) => !isMade).map(variable);
  return [
    "# What the clean-up sends. An id is not set before the site has answered the step that makes its record, and it is empty when that",
    "# answer does not prove that this run made the record.",
    `unset ${ids.join(" ")}`,
    ...others.map((name) => `${name}=""`),
    "LEFT=0",
    "HEAD_FILE=$(mktemp)",
    "",
    ...KEEP_ID,
    ...(others.length > 0 ? KEEP_VALUE : []),
    "",
    ...REMOVE,
    "clean_up() {",
    ...cleaning.calls.flatMap((planned, index) =>
      callLines(planned, calls[index] ?? { setup: [], args: [] }, ending)
    ),
    "}",
    "",
    "# Runs once when the script ends, also after an error or Ctrl-C. The exit code of the chain stays, and a record that is left makes a 0 a 1.",
    "finish() {",
    "  local code=$?",
    "  trap '' INT TERM HUP",
    "  trap - EXIT",
    "  set +e",
    "  clean_up",
    `  rm -rf ${hasJars ? '"$JAR_DIR" ' : ""}"$HEAD_FILE"`,
    "  if [[ $code == 0 && $LEFT == 1 ]]; then code=1; fi",
    '  exit "$code"',
    "}",
    "trap finish EXIT",
    onSignal("INT", 130),
    onSignal("TERM", 143),
    onSignal("HUP", 129),
    "",
  ];
};

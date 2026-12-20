// Pure: the texts of a request in a collection for Postman and Bruno, with a variable at each place that has a value of the run.
//
// Both tools put the value of {{name}} into a text as it is. So the form that a value needs at its place has a name of its own, such as
// json_of_rooms1_data_id, and the first script of the request makes it. A recorded text can have {{name}} in it too, and must not be read as a variable.

import type { CleanUpPlan } from "./clean-up-plan.ts";
import { pathKey } from "./plan-fields.ts";
import { answerName } from "./plan.ts";
import { neededValues } from "./playwright.ts";
import type {
  JsonBody,
  Json,
  JsonPath,
  Plan,
  PlannedHeader,
  PlanPart,
  Ref,
  SentStep,
} from "./types.ts";

/** How a value is written at its place: as it is, inside a JSON text, as a JSON number, or percent-encoded. */
export type Form = "raw" | "json_of" | "number_of" | "url_of";
interface Filled {
  name: string;
  form: Form;
}
/** A recorded text, or a variable. */
type Piece = string | Filled;

/** The variable that holds one "{". Both tools look for variables again in the text that they filled in, but Bruno only for other ones. */
export const BRACE = "qadaddy_brace";
const ESCAPED_BRACE = String.raw`\u007b`;

export const variableOf = ({ name, form }: Filled): string =>
  form === "raw" ? name : `${form}_${name}`;

/** The pieces as one text for the file. `brace` stands in the place of a recorded "{" that would begin a variable. */
const written = (pieces: Piece[], brace: string): string =>
  pieces
    .map((piece, at) => {
      if (typeof piece !== "string") {
        return `{{${variableOf(piece)}}}`;
      }
      const next = pieces[at + 1];
      const isBeforeVariable = next !== undefined && typeof next !== "string";
      return piece.replaceAll(
        isBeforeVariable ? /\{(?=\{|$)/gu : /\{(?=\{)/gu,
        brace
      );
    })
    .join("");

// ---------- the names of the variables ----------

/** The variables for the values of the answers. */
export interface Names {
  /** The variable for a value that a request sends. */
  of: (ref: Ref) => string;
  /** The variable for the value at `path` in the answer of a step. */
  at: (step: number, path: JsonPath) => string;
  all: string[];
  /** Those for a token that more than one answer gives. The newest one counts. */
  newest: string[];
}

const safeName = (text: string): string =>
  text.replaceAll(/[^A-Za-z0-9]+/gu, "_").replaceAll(/^_+|_+$/gu, "");
const freeName = (name: string, taken: Iterable<string>): string => {
  const names = new Set(taken);
  let free = name;
  for (let number = 2; names.has(free); number += 1) {
    free = `${name}_${number}`;
  }
  return free;
};

const keyOf = (step: number, path: JsonPath): string =>
  `${step}:${pathKey(path)}`;

export const namesOf = (plan: Plan, { kept }: CleanUpPlan): Names => {
  const values = new Map<string, string>();
  for (const index of plan.steps.keys()) {
    for (const { path } of neededValues(index, plan)) {
      const name = `${answerName(plan, index)}_${safeName(path.join("_")) || "answer"}`;
      values.set(keyOf(index, path), freeName(name, values.values()));
    }
  }
  const newest = new Map<string, string>();
  for (const { name, sources } of kept) {
    if (sources.length > 1) {
      newest.set(name, freeName(`newest_${safeName(name)}`, newest.values()));
    }
  }
  const at: Names["at"] = (step, path) => values.get(keyOf(step, path)) ?? "";
  return {
    at,
    of: ({ step, path, kept: value }) =>
      (value && newest.get(value.name)) ?? at(step, path),
    all: [...values.values(), ...newest.values()],
    newest: [...newest.values()],
  };
};

// ---------- a request ----------

interface Writing {
  plan: Plan;
  names: Names;
}

const partPiece = (
  part: PlanPart,
  form: Form,
  { plan, names }: Writing
): Piece => {
  if (typeof part === "string") {
    return part;
  }
  if (part.isEnding) {
    return { name: plan.ending, form: "raw" };
  }
  return { name: part.secret ?? names.of(part), form };
};

const urlPieces = (step: SentStep, writing: Writing): Piece[] => [
  { name: step.base, form: "raw" },
  ...step.url.map((part) =>
    partPiece(
      part,
      typeof part !== "string" && (part.secret !== undefined || part.encoded)
        ? "url_of"
        : "raw",
      writing
    )
  ),
];

const headerPieces = (header: PlannedHeader, { names }: Writing): Piece[] => {
  if (header.ref) {
    return [header.prefix, { name: names.of(header.ref), form: "raw" }];
  }
  const name = header.newValue?.name ?? header.secret ?? header.base;
  return [name === undefined ? (header.value ?? "") : { name, form: "raw" }];
};

const jsonPieces = (
  value: Json,
  path: JsonPath,
  body: JsonBody,
  writing: Writing
): Piece[] => {
  const key = pathKey(path);
  const ref = body.refs.get(key);
  if (ref?.asNumber) {
    return [{ name: writing.names.of(ref), form: "number_of" }];
  }
  const name = ref ? writing.names.of(ref) : body.secrets.get(key);
  if (name !== undefined) {
    return ['"', { name, form: "json_of" }, '"'];
  }
  const ended = body.endings.get(key);
  if (ended) {
    const inside = ended.map((piece) =>
      typeof piece === "string"
        ? JSON.stringify(piece).slice(1, -1)
        : partPiece(piece, "raw", writing)
    );
    return ['"', ...inside, '"'];
  }
  if (Array.isArray(value)) {
    return [
      "[",
      ...value.flatMap((item, index) => [
        index === 0 ? "" : ",",
        ...jsonPieces(item, [...path, index], body, writing),
      ]),
      "]",
    ];
  }
  if (value !== null && typeof value === "object") {
    return [
      "{",
      ...Object.entries(value).flatMap(([field, item], index) => [
        `${index === 0 ? "" : ","}${JSON.stringify(field)}:`,
        ...jsonPieces(item, [...path, field], body, writing),
      ]),
      "}",
    ];
  }
  return [JSON.stringify(value)];
};

const bodyPieces = (step: SentStep, writing: Writing): Piece[] | null => {
  const { body } = step;
  if (body === null) {
    return null;
  }
  if (body.raw !== undefined) {
    return [body.raw];
  }
  return body.parts
    ? body.parts.map((part) =>
        partPiece(part, body.encoded ? "url_of" : "raw", writing)
      )
    : jsonPieces(body.json, [], body, writing);
};

/** The texts of a request. `filled` are the variables in it, and `tokens` the recorded texts in double braces that could be read as one. */
export interface RequestText {
  url: string;
  headers: { key: string; value: string }[];
  body: string | null;
  filled: Filled[];
  tokens: string[];
}

// What both tools take for a variable: Postman a text without a brace, and Bruno also one with "{" in it.
const POSTMAN_TOKEN = /\{\{(?<name>[^{}]+)\}\}/gu;
const BRUNO_TOKEN = /\{\{(?<name>[^}]+)\}\}/gu;
const tokensIn = (pieces: Piece[]): string[] => {
  // Something that is no brace stands for each variable.
  const text = pieces
    .map((piece) => (typeof piece === "string" ? piece : " "))
    .join("");
  return [POSTMAN_TOKEN, BRUNO_TOKEN].flatMap((pattern) =>
    [...text.matchAll(pattern)].map(([token]) => token.slice(2, -2))
  );
};

export const requestText = (
  step: SentStep,
  plan: Plan,
  names: Names
): RequestText => {
  const writing = { plan, names };
  const url = urlPieces(step, writing);
  const headers = step.headers.map((header) => ({
    key: header.name,
    pieces: headerPieces(header, writing),
  }));
  const body = bodyPieces(step, writing);
  const isJson = step.body?.json !== undefined;
  const raw = [
    ...headers.map(({ pieces }) => pieces),
    isJson ? [] : (body ?? []),
  ];
  const brace = `{{${BRACE}}}`;
  return {
    url: written(url, brace),
    headers: headers.map(({ key, pieces }) => ({
      key,
      value: written(pieces, brace),
    })),
    body: body && written(body, isJson ? ESCAPED_BRACE : brace),
    filled: [...url, ...raw.flat(), ...(body ?? [])].filter(
      (piece) => typeof piece !== "string"
    ),
    tokens: [...new Set(raw.flatMap(tokensIn))],
  };
};

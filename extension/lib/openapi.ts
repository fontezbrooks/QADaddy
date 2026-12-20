// Pure: a first draft of the OpenAPI description of an API, from recordings of it. It is made to be shared, so it holds kinds and names only and no
// value of a recording. It says only what was seen: the addresses, the calls, the fields and the statuses that came. What does not fit is told.

import { expected, isObject, leaves } from "./correlate.ts";
import {
  compare,
  isPagesHeader,
  methodName,
  namedIn,
  payloadSchema,
  readCall,
  whyLeftOut,
} from "./openapi-calls.ts";
import type { Call, Named, Payload } from "./openapi-calls.ts";
import { answerKey, apiLinks, schemasOf } from "./openapi-links.ts";
import type { ApiLink } from "./openapi-links.ts";
import type { HasSecret } from "./openapi-names.ts";
import { templatesOf } from "./openapi-paths.ts";
import { fieldNamesOf, isValueName } from "./openapi-schema.ts";
import type { Schema } from "./openapi-schema.ts";
import { showsSignIn, signInOf, spellingOf } from "./openapi-sign-in.ts";
import type { SignIn } from "./openapi-sign-in.ts";
import { SAYS_NOTHING } from "./records.ts";
import type { Entry, Json, Link, Step } from "./types.ts";

/** The calls of one recording, without its secrets, and the links that are ticked. */
export interface Recorded {
  kept: Entry[];
  steps: Step[];
  activeLinks: Link[];
}
/** `count` is the number of operations in `text`. `notes` name by its place what the file does not have, or has only to be safe. */
export interface ApiDraft {
  text: string;
  count: number;
  notes: string[];
}

interface Parameter {
  name: string;
  in: "path" | "query" | "header";
  required: boolean;
  schema: Schema;
}
type Contents = Record<string, { schema?: Schema }>;
interface Answer {
  description: string;
  content?: Contents;
  links?: Record<string, ApiLink>;
}
interface Operation {
  operationId: string;
  description?: string;
  parameters?: Parameter[];
  requestBody?: { required: boolean; content: Contents };
  responses: Record<string, Answer>;
  security?: Record<string, string[]>[];
}
/** What all operations need. */
interface Shared {
  links: Map<string, ApiLink[]>;
  spelling: Map<string, string>;
}
interface Server {
  url: string;
}

const VERSION = "3.1.0";
const INFO = {
  title: "API from recordings",
  version: "draft",
  description:
    "A first draft that QADaddy wrote from recorded calls. It has only the calls, the fields and the statuses that were seen, and no values. Read it before you rely on it: a recording does not show what is optional, what a text may be, or which part of a path is fixed.",
};
const TEXT: Schema = { type: "string" };
const TEXTS: Schema = { type: "array", items: TEXT };
// The names under which an answer gives what a record is called in an address.
const NAMES_A_RECORD =
  /^(?:id|key|name|slug|code|handle|login|user[-_]?name)$|[-_]id$|(?:Id|ID)$|[Uu]uid$|UUID$|[Gg]uid$|GUID$/u;

const unique = (texts: string[]): string[] =>
  [...new Set(texts)].toSorted(compare);
const groupBy = <T>(
  items: T[],
  keyOf: (item: T) => string
): Map<string, T[]> => {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const group = groups.get(keyOf(item)) ?? [];
    group.push(item);
    groups.set(keyOf(item), group);
  }
  return new Map([...groups].toSorted(([a], [b]) => compare(a, b)));
};

// ---------- paths ----------

// Also { data: [] } and { data: { items: [] } }.
const isList = (answer: unknown, depth = 0): boolean =>
  Array.isArray(answer) ||
  (isObject(answer) &&
    depth < 2 &&
    Object.entries(answer).some(
      ([name, value]) => SAYS_NOTHING.test(name) && isList(value, depth + 1)
    ));

const recordNames = (json: Json): string[] =>
  leaves(json).flatMap(({ value, path }) =>
    typeof value === "string" && NAMES_A_RECORD.test(String(path.at(-1)))
      ? [value]
      : []
  );

const valuesOf = (payloads: Payload[]): Json[] =>
  payloads.flatMap(({ json }) => (json === undefined ? [] : [json]));

/** Every call with the path that the file has for it. What one recording shows of a path holds for all. */
const withPaths = (recordings: Recorded[], hasSecret: HasSecret): Call[] => {
  const read = recordings.flatMap(({ kept, steps, activeLinks }, recording) =>
    steps.map((step, index) => {
      const entry = expected(kept[index], "the call of a step");
      const call = readCall(step, entry, index, hasSecret);
      const linked = activeLinks.flatMap((link) =>
        link.toStep === index && link.where === "path" ? [link.at] : []
      );
      const secret = call.segments.flatMap((part, place) =>
        hasSecret(part) ? [place] : []
      );
      return { ...call, recording, proven: [...linked, ...secret] };
    })
  );
  const bodies = read.flatMap(({ sent, answer }) =>
    [sent, answer].filter((body) => body !== null)
  );
  const templates = templatesOf(
    read.map(({ segments, proven, answer }) => ({
      segments,
      proven,
      isList: isList(answer?.json),
    })),
    {
      given: new Set(valuesOf(bodies).flatMap(recordNames)),
      fields: fieldNamesOf(valuesOf(bodies.filter(({ isForm }) => !isForm))),
    }
  );
  return read.map((call, index) => {
    const template = expected(templates[index], "a path for each call");
    const operation = `${methodName(call)} ${template.path}`;
    return { ...call, template, operation };
  });
};

/** "GET /api/rooms/{roomId}" -> "getApiRoomsByRoomId" */
const idFor = (operation: string): string => {
  const [method = "", ...parts] = operation.split(/[ /]+/u);
  const words = parts
    .flatMap((part) => part.replace(/^\{/u, "by-").split(/[^A-Za-z0-9]+/u))
    .map((word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`);
  return `${method.toLowerCase()}${words.join("")}`;
};
/** `bases` with a number behind each one that was there before. */
const numbered = (bases: string[]): string[] => {
  const used = new Set<string>();
  return bases.map((base) => {
    let name = base;
    for (let number = 2; used.has(name); number += 1) {
      name = `${base}${number}`;
    }
    used.add(name);
    return name;
  });
};
/** Each link under the name of the operation that it leads to. */
const withNames = (links: ApiLink[]): Record<string, ApiLink> => {
  const names = numbered(links.map(({ operationId }) => operationId));
  return Object.fromEntries(
    links.map((link, index) => [expected(names[index], "a name"), link])
  );
};

// ---------- one operation ----------

const contentOf = (payloads: Payload[]): Contents =>
  Object.fromEntries(
    [...groupBy(payloads, ({ type }) => type)].map(([type, group]) => {
      const schema = payloadSchema(group);
      return [type, schema === undefined ? {} : { schema }];
    })
  );
/** True when one of the types in `payloads` has no body that was recorded. */
const isLost = (payloads: Payload[]): boolean =>
  [...groupBy(payloads, ({ type }) => type).values()].some((group) =>
    group.every((one) => one.isLost)
  );

const asParameter = (
  { name, isInEach, isRepeated }: Named,
  where: "query" | "header"
): Parameter => ({
  name,
  in: where,
  required: isInEach,
  schema: isRepeated ? TEXTS : TEXT,
});

const parametersOf = (
  calls: Call[],
  spelling: Map<string, string>
): Parameter[] => {
  const inPath = (calls[0]?.template.parameters ?? []).filter(
    (name) => name !== undefined
  );
  const inQuery = namedIn(calls, (call) =>
    call.query.filter((name) => !isValueName(name))
  );
  const inHeaders = namedIn(calls, ({ step }) => [
    ...new Set(
      step.headers
        .filter((header) => isPagesHeader(header))
        .map(({ name }) => spelling.get(name.toLowerCase()) ?? name)
    ),
  ]);
  return [
    ...inPath.map((name): Parameter => ({
      name,
      in: "path",
      required: true,
      schema: TEXT,
    })),
    ...inQuery.map((one) => asParameter(one, "query")),
    ...inHeaders.map((one) => asParameter(one, "header")),
  ];
};

const present = <T>(items: (T | null)[]): T[] =>
  items.filter((item) => item !== null);
const byStatus = (calls: Call[]): Map<string, Call[]> =>
  groupBy(calls, ({ step }) => String(step.status));

const answersOf = (
  calls: Call[],
  links: Map<string, ApiLink[]>
): Record<string, Answer> =>
  Object.fromEntries(
    [...byStatus(calls)].map(([status, group]): [string, Answer] => {
      const payloads = present(group.map(({ answer }) => answer));
      const { operation } = expected(group[0], "a call with this status");
      const found = links.get(answerKey(operation, Number(status))) ?? [];
      return [
        status,
        {
          description: "An answer that was recorded.",
          ...(payloads.length === 0 ? {} : { content: contentOf(payloads) }),
          ...(found.length === 0 ? {} : { links: withNames(found) }),
        },
      ];
    })
  );

const operationOf = (
  calls: Call[],
  operationId: string,
  { links, spelling, signIn }: Shared & { signIn: SignIn }
): Operation => {
  const parameters = parametersOf(calls, spelling);
  const bodies = present(calls.map(({ sent }) => sent));
  const { description, security } = signIn;
  return {
    operationId,
    ...(description === undefined ? {} : { description }),
    ...(parameters.length === 0 ? {} : { parameters }),
    ...(bodies.length === 0
      ? {}
      : {
          requestBody: {
            required: bodies.length === calls.length,
            content: contentOf(bodies),
          },
        }),
    responses: answersOf(calls, links),
    ...(security === undefined ? {} : { security }),
  };
};

// ---------- what is told ----------

const originsOf = (calls: Call[]): string[] =>
  unique(present(calls.map(({ origin }) => origin)));

const HIDDEN_SERVER =
  "The address of a server has a secret in it, so it is not in the file.";

const doubtNotes = ({ template: { path, doubts } }: Call): string[] =>
  doubts.map((place) => {
    const start = path.split("/").slice(0, place + 1);
    return `${start.join("/")}: part ${place} of this path can also be a fixed word. It is a parameter, to be safe.`;
  });

const leftOutNotes = (call: Call): string[] => {
  const why = whyLeftOut(call);
  return why === undefined
    ? []
    : [`${call.operation}: ${why}. It is not in the file.`];
};

const serverNotes = (path: string, calls: Call[]): string[] => {
  const { length } = originsOf(calls);
  return length > 1
    ? [
        `${path}: ${length} servers have this path. The file describes it once, for all of them.`,
      ]
    : [];
};

const operationNotes = (operation: string, calls: Call[]): string[] => {
  const lacks = [
    ...(isLost(present(calls.map(({ sent }) => sent))) ? ["body"] : []),
    ...[...byStatus(calls)].flatMap(([status, group]) =>
      isLost(present(group.map(({ answer }) => answer)))
        ? [`answer with ${status}`]
        : []
    ),
  ];
  return [
    ...(calls.some((call) => call.query.some(isValueName))
      ? [
          `${operation}: a name in its query is an id or another value, so it is not in the file.`,
        ]
      : []),
    ...lacks.map(
      (what) =>
        `${operation}: the recording does not have its ${what}, so only the type of the ${what.split(" ", 1).join("")} is in the file.`
    ),
  ];
};

// ---------- the file ----------

const serversFor = (origins: string[]): Server[] =>
  origins.map((url) => ({ url }));

const pathsOf = (
  byPath: Map<string, Call[]>,
  hasServers: boolean,
  operationFor: (operation: string, calls: Call[]) => Operation
): Record<string, unknown> =>
  Object.fromEntries(
    [...byPath].map(([path, calls]) => [
      path,
      {
        ...(hasServers ? { servers: serversFor(originsOf(calls)) } : {}),
        ...Object.fromEntries(
          [...groupBy(calls, ({ step }) => step.method.toLowerCase())].map(
            ([method, same]) => [
              method,
              operationFor(`${method.toUpperCase()} ${path}`, same),
            ]
          )
        ),
      },
    ])
  );

/**
 * The description of the API in `recordings`. The order of the recordings does not matter, and the same ones give the same text: everything in it is
 * sorted, and it has no date. `hasSecret` knows the secrets of all of them: what is one in one recording can be a name in another.
 */
export const generateOpenApi = (
  recordings: Recorded[],
  hasSecret: HasSecret
): ApiDraft => {
  const all = withPaths(recordings, hasSecret);
  const calls = all.filter((call) => whyLeftOut(call) === undefined);
  const byName = groupBy(calls, ({ operation }) => operation);
  const byPath = groupBy(calls, ({ template }) => template.path);
  const names = [...byName.keys()];
  const uniqueIds = numbered(names.map(idFor));
  const ids = new Map(
    names.map((name, index) => [name, expected(uniqueIds[index], "an id")])
  );
  const spelling = spellingOf(calls.map(({ step }) => step));
  const { links, notes } = apiLinks(
    recordings.map(({ activeLinks }, number) => {
      const own = calls.filter(({ recording }) => recording === number);
      return {
        links: activeLinks,
        calls: new Map(own.map((call) => [call.index, call])),
      };
    }),
    { ids, spelling, schemaFor: schemasOf(calls) }
  );
  const isShown = recordings.map(({ steps }) => showsSignIn(steps));
  const signIns = new Map(
    [...byName].map(([operation, group]) => [
      operation,
      signInOf(group, spelling, ({ recording }) => isShown[recording] === true),
    ])
  );
  const schemes = [...signIns.values()]
    .flatMap((signIn) => [...signIn.schemes])
    .toSorted(([a], [b]) => compare(a, b));

  const origins = originsOf(calls);
  const isHidden = calls.some(({ origin }) => origin === null);
  const file = {
    openapi: VERSION,
    info: INFO,
    servers: serversFor(origins),
    paths: pathsOf(byPath, origins.length > 1 || isHidden, (operation, same) =>
      operationOf(same, expected(ids.get(operation), "an id"), {
        links,
        spelling,
        signIn: expected(signIns.get(operation), "a sign-in"),
      })
    ),
    ...(schemes.length === 0
      ? {}
      : { components: { securitySchemes: Object.fromEntries(schemes) } }),
  };
  return {
    text: `${JSON.stringify(file, null, 2)}\n`,
    count: byName.size,
    notes: unique([
      ...notes,
      ...calls.flatMap(doubtNotes),
      ...[...byName].flatMap(([name, group]) => operationNotes(name, group)),
      ...[...byPath].flatMap(([path, group]) => serverNotes(path, group)),
      ...(isHidden ? [HIDDEN_SERVER] : []),
      ...all.flatMap(leftOutNotes),
    ]),
  };
};

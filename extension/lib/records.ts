// Pure: the records that a browser test uses and that were there before the recording. The test has a variable for the id of
// each, with the recorded id as its default, so that it can run on another database too.

import { escapeTemplate, fieldVariable, numbered } from "./codegen.ts";
import {
  expected,
  isIdLike,
  leaves,
  parseJson,
  safeDecode,
} from "./correlate.ts";
import type { NamedRecord, Step } from "./types.ts";

// how long a row may take, when its list was not slow: it can have to be scrolled through
export const ROW_S = 20;
// Words of an address or an answer that do not say what a record is.
const SAYS_NOTHING =
  /^(?:api|rest|graphql|query|search|find|list|lists?ing|index|all|app|data|items?|results?|records?|rows?|nodes?|edges|entries|entities|content|contents|value|values|payload|response|body|page|v\d+)$/iu;
// "id", "roomId", "room_id"
const OWN_ID = /^(?<owner>.*?)[_-]?(?:id|uuid|guid)$/iu;

const isWord = (text: unknown): text is string =>
  typeof text === "string" &&
  /[a-z]{2}/iu.test(text) &&
  !isIdLike(text) &&
  !SAYS_NOTHING.test(text);

// "categories" -> "category". Only the usual endings: a name that is a little odd still works.
const singular = (word: string): string =>
  /ies$/iu.test(word)
    ? word.replace(/ies$/iu, "y")
    : /(?:ss|us|is)$/iu.test(word)
      ? word
      : /(?:ss|x|ch|sh)es$/iu.test(word)
        ? word.slice(0, -2)
        : word.replace(/s$/iu, "");

/** An id, with the word before it when that says something. */
interface FoundId {
  id: string;
  word?: string;
}

/** The ids in the text of an address, each with the word before it, as { id, word }: "/rooms/<id>" -> { id, word: "rooms" }. */
const idsInAddress = (
  text: string,
  isOld: (value: string) => boolean
): FoundId[] => {
  const [path, ...more] = text.split(/(?=[?#])/u);
  const inPath = expected(path, "the path of an address")
    .split("/")
    .map(safeDecode);
  const inRest = more
    .join("")
    .split(/[/?&=#]/u)
    .map(safeDecode);
  const pick = (
    parts: string[],
    isWanted: (part: string) => boolean
  ): FoundId[] =>
    parts.flatMap((id, at) => {
      if (!isWanted(id)) {
        return [];
      }
      const word = OWN_ID.exec(parts[at - 1] ?? "")?.[1] || parts[at - 1];
      return [{ id, ...(isWord(word) ? { word } : {}) }];
    });
  // After the path only what an answer had returned: a code or a token can stand there too.
  return [
    ...pick(inPath, (part) => isIdLike(part) || isOld(part)),
    ...pick(inRest, isOld),
  ];
};

/** What the first answer with `id` calls it: the name of its field, of the list around it, or the address. */
const wordInAnswers = (id: string, steps: Step[]): string | undefined => {
  for (const { url, responseBody } of steps) {
    const path = leaves(parseJson(responseBody)).find(
      ({ value }) => String(value) === id
    )?.path;
    if (path === undefined) {
      continue;
    }
    const [field, ...around] = path
      .filter((key) => typeof key === "string")
      .toReversed();
    return [
      OWN_ID.exec(field ?? "")?.[1],
      ...around,
      ...new URL(url).pathname.split("/").map(safeDecode).toReversed(),
    ].find(isWord);
  }
  return undefined;
};

/**
 * The records among `places`, the ids and addresses of a test in their order: { id } or { address }. Returns [{ id, name }] with
 * a name for each, such as QADADDY_ROOM_ID. None of `taken` is used. `isOld` tells of a value whether an answer returned it.
 */
export const namedRecords = (
  places: ({ id: string } | { address: string })[],
  {
    steps,
    isOld,
    taken,
  }: { steps: Step[]; isOld: (value: string) => boolean; taken: string[] }
): NamedRecord[] => {
  const found = places.flatMap((place): FoundId[] =>
    "id" in place ? [place] : idsInAddress(place.address, isOld)
  );
  return [...new Set(found.map(({ id }) => id))].reduce<NamedRecord[]>(
    (records, id) => {
      const word =
        found.find((one) => one.id === id && one.word !== undefined)?.word ??
        wordInAnswers(id, steps) ??
        "record";
      const name = `${fieldVariable([singular(word)]).replace(/(?<=^QADADDY_)SECRET_.*/u, "RECORD")}_ID`;
      const isFree = (candidate: string): boolean =>
        !taken.includes(candidate) &&
        records.every((other) => other.name !== candidate);
      const at = Array.from(
        { length: taken.length + records.length + 1 },
        (_, index) => index
      ).find((index) => isFree(numbered(name, index)));
      return [
        ...records,
        { id, name: numbered(name, expected(at, "a name that is free")) },
      ];
    },
    []
  );
};

const escapePattern = (text: string): string =>
  text.replaceAll(/[.*+?^${}()|[\]\\/]/gu, "\\$&");

/**
 * `text`, an address, with the ids of `records` replaced by what `write` makes of their name and of the function that writes the
 * id as it was recorded there. A site can send "a=" as it is, or as "a%3D".
 */
export const withRecords = (
  text: string,
  records: NamedRecord[],
  write = (name: string, encode: string): string => `\${${encode}(${name})}`
): string => {
  const forms = records
    .flatMap(({ id, name }): [form: string, code: string][] => [
      [encodeURIComponent(id), write(name, "encodeURIComponent")],
      [id, write(name, "encodeURI")],
    ])
    .filter(
      ([form], at, all) => all.findIndex(([other]) => other === form) === at
    )
    .toSorted(([a], [b]) => b.length - a.length);
  if (forms.length === 0) {
    return text;
  }
  return text.replaceAll(
    new RegExp(
      `(?<=[/=&])(${forms.map(([form]) => escapePattern(form)).join("|")})(?=$|[/?&#])`,
      "gu"
    ),
    (form) =>
      expected(
        forms.find(([one]) => one === form),
        "the id that was found"
      )[1]
  );
};

/** `text` as code, with each of `ids` ([{ id, code }]) in it replaced by its code: `a[href="/rooms/${QADADDY_ROOM_ID}"]`. */
export const textWithIds = (
  text: string,
  ids: { id: string; code: string }[]
): string => {
  // an id can begin with another one
  const known = ids
    .filter(({ id }) => text.includes(id))
    .toSorted((a, b) => b.id.length - a.id.length);
  if (known.length === 0) {
    return JSON.stringify(text);
  }
  const parts = text.split(
    new RegExp(`(${known.map(({ id }) => escapePattern(id)).join("|")})`, "u")
  );
  return `\`${parts.map((part) => known.find(({ id }) => id === part)?.code ?? escapeTemplate(part)).join("")}\``;
};

/** The variables of `records`, for the top of the test. */
export const recordVariables = (records: NamedRecord[]): string[] =>
  records.map(
    ({ id, name }) =>
      `const ${name} = recordId(${JSON.stringify(name)}, ${JSON.stringify(id)});`
  );

export const RECORD_ID = [
  "// The id of a record that was there before the recording. Another database has others: set the variable to the id of one of",
  "// those. It goes into addresses and into selectors, so a sign with a meaning there is refused.",
  "function recordId(name: string, recorded: string): string {",
  "  const id = process.env[name] || recorded;",
  "  const isSafe = /^[\\w.~:+=/-]{6,}$/.test(id) && (recorded.includes('/') || !id.includes('/'));",
  `  if (id !== recorded && !isSafe) throw new Error(\`\${name} cannot be used as an id. It must have 6 characters or more, and only letters, digits and . _ ~ : + = -\`);`,
  "  return id;",
  "}",
  "",
];

// The helper that waits for the row of a record.
export const SHOW_ROW = [
  "// Waits for a row. A long list draws only the rows in sight, so a second after the list should be there each list of such rows",
  "// is scrolled through. Some lists load what comes into sight, so that gets its time. took: the seconds until the list was there",
  "// in the recording. variable: the one that holds the id, for a record that was there before.",
  "async function showRow(row: Locator, rows: Locator, took = 0, variable = ''): Promise<void> {",
  `  const advice = variable === '' ? '' : \` in \${variable}. Is this another database? Then set \${variable} to the id of a record there\`;`,
  "  const startedAt = Date.now();",
  "  const page = rows.page();",
  "  const loading = new Set<Request>(); // since the last scroll",
  "  let [scrolledAt, loadedAt] = [0, 0];",
  "  const onRequest = (request: Request) => { if (['fetch', 'xhr'].includes(request.resourceType())) loading.add(request); };",
  "  const onEnd = (request: Request) => { if (loading.delete(request)) loadedAt = Date.now(); };",
  "  page.on('request', onRequest).on('requestfinished', onEnd).on('requestfailed', onEnd);",
  "  await waitUntil(async () => {",
  "    if (await row.count() > 0) return true;",
  "    const isLoading = (loading.size > 0 || Date.now() - loadedAt < 200) && Date.now() - scrolledAt < 5_000;",
  "    if (isLoading || Date.now() - startedAt < (took + 1) * 1_000) return false;",
  "    loading.clear();",
  "    scrolledAt = Date.now();",
  "    await rows.evaluateAll((elements) => {",
  "      const scrolls = (node: Element) => node.scrollHeight > node.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(node).overflowY);",
  "      const listOf = (node: Element | null): Element => (node === null ? document.scrollingElement! : scrolls(node) ? node : listOf(node.parentElement));",
  `      const usable = elements.filter((element) => element.closest('[aria-hidden="true"], [inert]') === null); // not a hidden copy of the list`,
  "      for (const list of new Set((usable.length > 0 ? usable : elements).map((element) => listOf(element.parentElement)))) {",
  "        const isAtEnd = list.scrollTop + list.clientHeight >= list.scrollHeight - 1;",
  "        list.scrollTop = isAtEnd ? 0 : list.scrollTop + list.clientHeight * 0.8;",
  "      }",
  "    }).catch(() => {}); // the list was drawn anew meanwhile",
  "    return false;",
  `  }, \`no row with the id of this record\${advice}\`, Math.max(${ROW_S}, 10 + 2 * took) * 1_000);`,
  "  page.off('request', onRequest).off('requestfinished', onEnd).off('requestfailed', onEnd);",
  "}",
  "",
];

export const NEW_ID = [
  "// The id of a record that is new in a list: in `after` and not in `before`, an older answer to the same call. `nth` counts the new ones.",
  "function newId(after: any, before: any, path: (string | number)[], nth: number): string {",
  "  const valuesAt = (body: any) => path.reduce<any[]>((found, key) => found.flatMap((value) => (typeof key === 'number' ? (Array.isArray(value) ? value : []) : value?.[key] === undefined ? [] : [value[key]])), [body]);",
  "  const known = new Set(valuesAt(before));",
  "  const id = valuesAt(after).filter((value) => !known.has(value))[nth];",
  "  if (id === undefined) throw new Error('The list has no new record, and the recording had one.');",
  "  return String(id);",
  "}",
  "",
];

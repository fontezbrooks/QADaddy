// Pure: which parts of the recorded paths are fixed, and which are a parameter in the description of an API (openapi.ts). What stays in a path is
// in the file for good, so a part stays only when it is made of ordinary words and nothing shows it as a value.

import { expected, isIdLike } from "./correlate.ts";
import { SAYS_NOTHING, singular } from "./records.ts";
import { standInsIn } from "./stand-ins.ts";
import { isOrdinary } from "./words.ts";

/** The path of a call: its parts without their encoding, the first one empty, and the places of those that a link leads to. `isList`: its answer is one. */
export interface PathCall {
  segments: string[];
  proven: number[];
  isList: boolean;
}
/** What the recordings say besides the paths: `given` are the values that name a record, such as a user name, and `fields` the names of fields. */
export interface Known {
  given: Set<string>;
  fields: Set<string>;
}
/** The path as the file has it, with the names of its parameters by their place. `doubts` are the places that became one only to be safe. */
export interface Template {
  path: string;
  parameters: (string | undefined)[];
  doubts: number[];
}

const DIGITS = /^\d+$/u;
const WORDS = /^[a-z]+(?:[-_.][a-z]+)*$/iu;
const WORD = /[A-Z]?[a-z]+|[A-Z]+(?![a-z])/gu;
// The name of a program on the server, such as "search.php". The page has it in its own code: it names no record and no person.
const PROGRAM_FILE =
  /^[a-z]+(?:[-_][a-z]+)*\.(?:php|aspx?|jsp|cgi|pl|do|action|cfm|ashx|asmx)$/iu;

// What the engine takes for an id everywhere, a short number, or what stands for a secret.
const looksLikeId = (part: string): boolean =>
  isIdLike(part) || DIGITS.test(part) || standInsIn(part).length > 0;

/** "meeting-assets" -> "meetingAssetId" */
const idName = (word: string): string => {
  const [first = "", ...more] = singular(word).split(/[^A-Za-z0-9]+/u);
  const rest = more.map(
    (part) => `${part.charAt(0).toUpperCase()}${part.slice(1)}`
  );
  return `${first.charAt(0).toLowerCase()}${first.slice(1)}${rest.join("")}Id`;
};

const withName = (
  { path, parameters, doubts }: Template,
  base: string,
  isDoubt: boolean
): Template => {
  const used = new Set(parameters.filter((name) => name !== undefined));
  let name = base;
  for (let number = 2; used.has(name); number += 1) {
    name = `${base}${number}`;
  }
  return {
    path: `${path}/{${name}}`,
    parameters: [...parameters, name],
    doubts: isDoubt ? [...doubts, parameters.length] : doubts,
  };
};

/** "doctorId" -> "doctor" and "id" */
const wordsIn = (name: string): string[] =>
  (name.match(WORD) ?? []).map((word) => singular(word.toLowerCase()));

/**
 * The path of each of `calls` as the file has it. What one call proves holds for the same part in all of them, so they are given together.
 * A part is a value when a link leads to it, when it looks like an id, or when a record has it as its name and a noun stands before it. It is
 * fixed when it is made of ordinary words. An unusual word is also fixed when no noun says whose id it could be, and the fields have it too, or an id
 * follows it, or its answer is a list: then it is a collection. The name of a program file at the end of a path is fixed too. Anything else
 * is in doubt, and becomes a parameter.
 */
export const templatesOf = (
  calls: PathCall[],
  { given, fields }: Known
): Template[] => {
  const vocabulary = new Set([...fields].flatMap(wordsIn));
  const isVocabulary = (part: string): boolean =>
    WORDS.test(part) && wordsIn(part).every((word) => vocabulary.has(word));

  const isValue = (
    { segments, proven }: PathCall,
    place: number,
    hasNoun: boolean
  ): boolean => {
    const part = segments[place] ?? "";
    return (
      proven.includes(place) ||
      looksLikeId(part) ||
      (hasNoun && given.has(part))
    );
  };
  const isCollection = (
    call: PathCall,
    place: number,
    hasNoun: boolean
  ): boolean =>
    !hasNoun &&
    WORDS.test(call.segments[place] ?? "") &&
    (place === call.segments.length - 1
      ? call.isList
      : isValue(call, place + 1, false));

  /** The templates with the part at `place` of each path added. */
  const longer = (templates: Template[], place: number): Template[] => {
    const parts = calls.map((call, index) => {
      const template = expected(templates[index], "the path of a call");
      const part = call.segments[place];
      const word = call.segments[place - 1] ?? "";
      const hasNoun =
        template.parameters[place - 1] === undefined &&
        word !== "" &&
        !SAYS_NOTHING.test(word);
      const key = JSON.stringify([template.path, part]);
      return { call, template, part, word, hasNoun, key };
    });
    const keysWhere = (is: typeof isValue): Set<string> =>
      new Set(
        parts
          .filter(({ call, hasNoun }) => is(call, place, hasNoun))
          .map(({ key }) => key)
      );
    const values = keysWhere(isValue);
    const collections = keysWhere(isCollection);
    return parts.map(({ call, template, part, hasNoun, word, key }) => {
      if (part === undefined) {
        return template;
      }
      const isFixed =
        part === "" ||
        isOrdinary(part) ||
        (place === call.segments.length - 1 && PROGRAM_FILE.test(part)) ||
        (!hasNoun && isVocabulary(part)) ||
        collections.has(key);
      if (isFixed && !values.has(key)) {
        return {
          ...template,
          path: `${template.path}/${part}`,
          parameters: [...template.parameters, undefined],
        };
      }
      // Two values in a row have one noun.
      const before = template.parameters[place - 1]?.replace(/\d+$/u, "");
      const name = hasNoun ? idName(word) : (before ?? "id");
      return withName(template, name, !values.has(key));
    });
  };

  const length = Math.max(0, ...calls.map(({ segments }) => segments.length));
  let templates = calls.map((): Template => ({
    path: "",
    parameters: [undefined],
    doubts: [],
  }));
  for (let place = 1; place < length; place += 1) {
    templates = longer(templates, place);
  }
  return templates;
};

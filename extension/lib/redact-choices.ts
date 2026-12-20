// Pure: takes the secrets out of the choices that a file keeps next to its entries. Each one gets the stand-in that the entries have, so it
// still fits its call when the file is opened again. redact.ts says what a secret is.

import { parseJson } from "./correlate.ts";
import { REQUEST, cleanPath, cleanText } from "./redact-text.ts";
import type { Visit } from "./redact-text.ts";
import type { Recording } from "./types.ts";

/** The choices with a text in them that was recorded or typed. A mark for the clean-up is a number and a method. */
export type SavedChoices = Pick<
  Recording,
  "origins" | "untickedLinks" | "skipFields" | "uniqueValues" | "refusals"
>;

// "2:body:" and the path of the field in the body, as correlate() writes it. The other places have a number.
const BODY_KEY = /^(?<place>\d+:body:)(?<path>\[.*\])$/su;
const cleanKey = (key: string, visit: Visit): string => {
  const { place, path } = BODY_KEY.exec(key)?.groups ?? {};
  const names = parseJson(path);
  return place === undefined || !Array.isArray(names)
    ? key
    : `${place}${JSON.stringify(names.map((name) => (typeof name === "string" ? visit.known(name) : name)))}`;
};

// "data.list[].url". A long secret can have a dot in it, as a JWT has. A short one is looked for as a whole name only.
const cleanField = (path: string, visit: Visit): string =>
  visit
    .known(path)
    .split(/(?<sign>\.|\[\])/u)
    .map((name) => visit.known(name))
    .join("");

// "other user: GET /rooms/*", with the operation of GraphQL behind it.
const cleanCall = (call: string, visit: Visit): string =>
  call
    .split(/(?<space>\s+)/u)
    .map((word) =>
      word.startsWith("/")
        ? cleanPath(word, visit)
        : cleanText(word, visit, REQUEST)
    )
    .join("");

/** `choices` with each secret that `visit` knows replaced. `addresses` are those of the saved calls, which stay as they are: so do the choices that name one. */
export const cleanChoices = <Choices extends SavedChoices>(
  choices: Choices,
  visit: Visit,
  addresses: Set<string>
): Choices => ({
  ...choices,
  origins: choices.origins.map((origin) =>
    addresses.has(origin) ? origin : visit.knownInAnyCase(origin)
  ),
  untickedLinks: choices.untickedLinks.map((key) => cleanKey(key, visit)),
  skipFields: choices.skipFields.map((path) => cleanField(path, visit)),
  uniqueValues: choices.uniqueValues.map((value) =>
    cleanText(value, visit, REQUEST)
  ),
  refusals: {
    ...choices.refusals,
    openCalls: choices.refusals.openCalls.map((call) => cleanCall(call, visit)),
  },
});

/** The texts that a person can have typed, one a line. */
export const choiceTexts = ({ skipFields, refusals }: SavedChoices): string =>
  [...skipFields, ...refusals.openCalls].join("\n");

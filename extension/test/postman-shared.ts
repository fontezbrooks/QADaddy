// What the tests of the collection for Postman and Bruno share: it is written from hand-made calls, and read again as a tool reads it.

import { postmanOf } from "../lib/recording.ts";
import type { Entry, Recording } from "../lib/types.ts";
import { get, listOf, parse, stringOf } from "./helpers.ts";
import { playCollection } from "./postman-stand-in.ts";
import type {
  Play,
  PlayedCollection,
  PostmanCall,
  PostmanReply,
  Tool,
} from "./postman-stand-in.ts";
import { recordingOf } from "./redact-shared.ts";

export const collectionOf = (
  entries: Entry[],
  more: Partial<Recording> = {}
) => {
  const made = postmanOf({ ...recordingOf(entries), ...more });
  const file = parse(made.text);
  return { ...made, file, items: listOf(get(file, "item"), "the requests") };
};

export const namesIn = (items: unknown[]): string[] =>
  items.map((item) => stringOf(get(item, "name"), "a name"));
/** A script of a request as one text. */
export const scriptIn = (
  item: unknown,
  listen: "prerequest" | "test"
): string =>
  listOf(
    get(
      listOf(get(item, "event"), "the scripts").find(
        (one) => get(one, "listen") === listen
      ),
      "script",
      "exec"
    ),
    "the lines"
  ).join("\n");
/** The variables of the collection with their values. */
export const variablesIn = (file: unknown): Record<string, string> =>
  Object.fromEntries(
    listOf(get(file, "variable"), "the variables").map((one) => [
      stringOf(get(one, "key"), "a name"),
      stringOf(get(one, "value"), "a value"),
    ])
  );
/** The body of a request as it stands in the file. */
export const rawIn = (item: unknown): string =>
  stringOf(get(item, "request", "body", "raw"), "a body");

/** Runs a collection whose answers come from `replies`, one for each call in the order in which they are sent. */
export const ran = (
  text: string,
  tool: Tool,
  replies: (PostmanReply | null)[],
  more: Pick<Play, "set" | "only" | "older"> = {}
): Promise<PlayedCollection> => {
  const rest = [...replies];
  return playCollection(text, {
    tool,
    ...more,
    reply: (call: PostmanCall): PostmanReply | null => {
      const next = rest.shift();
      if (next === undefined) {
        throw new Error(`No answer was made up for ${call.name}.`);
      }
      return next;
    },
  });
};
/** The address behind the host. */
export const pathOf = ({ url }: PostmanCall): string =>
  url.replace(/^https?:\/\/[^/]+/u, "");

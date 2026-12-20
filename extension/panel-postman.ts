// "Export Postman" in the panel: the calls of the list as a collection for Postman and Bruno. What is in it is decided in lib/postman.ts.

import { fileName, postmanOf } from "./lib/recording.ts";
import type { Recording } from "./lib/types.ts";
import { download, messageOf } from "./panel-parts.ts";

/** Downloads the collection of a recording, and gives what the panel says then. Redact secrets has no say in it: they are never in this file. */
export const exportPostman = (
  recording: Recording
): { text: string; isError: boolean } => {
  try {
    const { text, count, notes } = postmanOf(recording);
    const name = fileName(recording).replace(
      /\.har\.json$/u,
      ".postman_collection.json"
    );
    download(name, text);
    const done = `Exported ${count} request${count === 1 ? "" : "s"} as ${name}, for Postman and Bruno. Names, email addresses and other values are still in it.`;
    return { text: [done, ...notes].join("\n"), isError: false };
  } catch (error) {
    return {
      text: `Could not export the collection: ${messageOf(error)}`,
      isError: true,
    };
  }
};

// "Export Postman" in the panel: the calls of the list as a collection for Postman and Bruno. What is in it is decided in lib/postman.ts.

import { fileName, postmanOf } from "./lib/recording.ts";
import type { Recording } from "./lib/types.ts";
import { download, messageOf } from "./panel-parts.ts";

/**
 * Downloads the collection of a recording, and gives what the panel says then. Like a script, it holds the recorded secrets, unless an older
 * version cleaned the file; the panel then says what Save says of such a file.
 */
export const exportPostman = (
  recording: Recording
): { text: string; isError: boolean } => {
  try {
    const { text, count, notes, hasSecrets } = postmanOf(recording);
    const name = fileName(recording).replace(
      /\.har\.json$/u,
      ".postman_collection.json"
    );
    download(name, text);
    const start = `Exported ${count} request${count === 1 ? "" : "s"} as ${name}, for Postman and Bruno.`;
    const done = hasSecrets
      ? `${start} This file holds your password, cookies and tokens. Do not share it.`
      : `${start} Names, email addresses and other values are still in it.`;
    return { text: [done, ...notes].join("\n"), isError: hasSecrets };
  } catch (error) {
    return {
      text: `Could not export the collection: ${messageOf(error)}`,
      isError: true,
    };
  }
};

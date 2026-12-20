// "Export OpenAPI" in the panel: a draft of the description of the API, from the calls of the list. What is in it is decided in lib/openapi.ts.

import { fileName, openApiOf } from "./lib/recording.ts";
import type { Recording } from "./lib/types.ts";
import { download, messageOf } from "./panel-parts.ts";

/** Downloads the description, and gives what the panel says then. Redact secrets has no say in it: no value is ever in this file. */
export const exportOpenApi = (
  recording: Recording
): { text: string; isError: boolean } => {
  try {
    const { text, count, notes } = openApiOf([recording]);
    if (count === 0) {
      const none = "No OpenAPI file: there is no call that it can describe.";
      return { text: [none, ...notes].join("\n"), isError: true };
    }
    const name = fileName(recording).replace(/\.har\.json$/u, ".openapi.json");
    download(name, text);
    const done = `Exported a draft of ${count} call${count === 1 ? "" : "s"} as ${name}. It has no values. The names of fields and the fixed parts of the addresses are in it.`;
    return { text: [done, ...notes].join("\n"), isError: false };
  } catch (error) {
    return {
      text: `Could not export the OpenAPI file: ${messageOf(error)}`,
      isError: true,
    };
  }
};

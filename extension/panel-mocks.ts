// "Export mocks" in the panel: the answers of the list as a file for the routeFromHAR() of Playwright. What is in it is decided in lib/mocks.ts.

import { fileName, mocksOf } from "./lib/recording.ts";
import type { Recording } from "./lib/types.ts";
import { download, messageOf } from "./panel-parts.ts";

/** Downloads the mocks of a recording, and gives what the panel says then. Redact secrets has no say in it: they are never in this file. */
export const exportMocks = (
  recording: Recording
): { text: string; isError: boolean } => {
  try {
    const { text, count, leftOut } = mocksOf(recording);
    const named = leftOut.map((call) => `Not in the mocks: ${call}`);
    if (count === 0) {
      const none =
        "No mocks: there is no call with an answer that Playwright can give.";
      return { text: [none, ...named].join("\n"), isError: true };
    }
    const name = fileName(recording).replace(/\.har\.json$/u, ".mocks.har");
    download(name, text);
    const done = `Exported ${count} answer${count === 1 ? "" : "s"} as ${name}, for routeFromHAR() of Playwright. Names, email addresses and other values are still in it.`;
    return { text: [done, ...named].join("\n"), isError: false };
  } catch (error) {
    return {
      text: `Could not export the mocks: ${messageOf(error)}`,
      isError: true,
    };
  }
};

// "Save values" in the panel: the recorded values that a script must not hold, in a file that the scripts read beside them and that
// Postman, newman and Bruno import as an environment. What is in it is decided in lib/saved-values.ts.

import { valuesOf } from "./lib/recording.ts";
import type { Recording } from "./lib/types.ts";
import { download, messageOf } from "./panel-parts.ts";

/** Downloads the file of saved values of a recording, and gives what the panel says then. */
export const saveValues = (
  recording: Recording
): { text: string; isError: boolean } => {
  try {
    const file = valuesOf(recording);
    if (file === null) {
      return {
        text: "No script of this recording needs a value that it does not hold.",
        isError: false,
      };
    }
    download(file.name, file.text);
    return {
      text: `Saved ${file.name}. It holds the session cookie that the browser sent and the other secrets the scripts would ask for. Put it beside the script, or import it into Postman or Bruno as an environment. Do not share it, and add ${file.name} to .gitignore.`,
      isError: true,
    };
  } catch (error) {
    return {
      text: `Could not save the values: ${messageOf(error)}`,
      isError: true,
    };
  }
};

/** True when Save values is off: when the other exports are (`isOff`), and when no script needs a value it does not hold. */
export const isValuesOff = (isOff: boolean, recording: Recording): boolean =>
  isOff || valuesOf(recording) === null;

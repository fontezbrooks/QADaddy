// "Save Postman values" in the panel: the environment for the collection of Export Postman, with the recorded values of the variables that the
// collection names without a value. Postman, newman and Bruno import it. The scripts of the panel hold their values and do not read it.
// What is in it is decided in lib/saved-values.ts.

import { valuesOf } from "./lib/recording.ts";
import type { Recording } from "./lib/types.ts";
import { download, messageOf } from "./panel-parts.ts";

/** What the panel says of the values that are not in the file. The names are those of the collection, never recorded text. */
const leftOutNote = (names: string[]): string[] =>
  names.length === 0
    ? []
    : [
        `It leaves out ${names.join(", ")}: the recorded value has braces that Postman and Bruno would read as a variable, also one of your computer, and send to the site. The collection cannot send such a value as it was recorded.`,
      ];

/** Downloads the file of saved values of a recording, and gives what the panel says then. */
export const saveValues = (
  recording: Recording
): { text: string; isError: boolean } => {
  try {
    const file = valuesOf(recording);
    if (file === null) {
      return {
        text: "The collection of this recording needs no value that it does not hold.",
        isError: false,
      };
    }
    download(file.name, file.text);
    return {
      text: [
        `Saved ${file.name}, the environment for the collection of Export Postman. It holds the session cookie that the browser sent, the other secrets that the collection names, and the address of each origin, so that each cookie goes only to its own origin. Import it into Postman or Bruno with that collection. Do not share it, and add ${file.name} to .gitignore.`,
        ...leftOutNote(file.leftOut),
      ].join(" "),
      isError: true,
    };
  } catch (error) {
    return {
      text: `Could not save the values: ${messageOf(error)}`,
      isError: true,
    };
  }
};

/** True when Save Postman values is off: when the other exports are (`isOff`), and when the collection needs no value that it does not hold. */
export const isValuesOff = (isOff: boolean, recording: Recording): boolean =>
  isOff || valuesOf(recording) === null;

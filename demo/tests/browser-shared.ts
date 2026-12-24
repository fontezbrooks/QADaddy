// What the tests of the browser test share: small sites, and recordings of them.

import {
  get,
  listOf,
  parse,
  stringOf as textOf,
} from "../../extension/test/helpers.ts";
import { testIn } from "./browser-project.ts";
import type * as clicksPage from "./clicks-page.ts";

/** The steps of the last run as the JSON report has them: [title, ...titles of the steps in it]. */
export const stepsOf = (printed: string): string[][] =>
  listOf(
    get(testIn(printed), "results", 0, "steps"),
    "the steps of the report"
  ).map((step) =>
    [step, ...listOf(get(step, "steps") ?? [], "the steps in a step")].map(
      (one) => textOf(get(one, "title"), "the title of a step")
    )
  );

// ---------- the demo ----------

/** The browser test of the chain, the file that Save gave, and what the panel showed. */
export interface Chain {
  text: string;
  file: string;
  list: clicksPage.ListedActions;
  run: string;
  note: string;
  /** The line above the script that names the step that signs in. */
  signIn: string;
  hint: string;
  hasSkipFields: boolean;
}

/** The actions in a saved file. */
export const actionsIn = (file: string): unknown[] =>
  listOf(get(parse(file), "log", "_QADaddy", "actions"), "the saved actions");

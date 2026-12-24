// What the Playwright test and the clicks test hold to start with the session that `qadaddy sign-in` saved: only `qadaddy run` gives
// them its path, and only for a recording that has no sign-in that the test can replay.

import { isSecret } from "./browser-code.ts";
import { PASSWORD_FIELD } from "./plan-fields.ts";
import { cookieNote } from "./plan.ts";
import type { Action, Link, Step } from "./types.ts";

/** The lines that load the session at `path` as the storageState of the test, or none without a path. */
export const sessionLines = (path: string | undefined): string[] =>
  path === undefined
    ? []
    : [
        "// The recording starts signed in, so the test starts with the session that qadaddy sign-in saved.",
        `test.use({ storageState: ${JSON.stringify(path)} });`,
        "",
      ];

// A password typed into the page: a sign-in. Another secret, such as an API key on a page of settings, is none.
const isPassword = (action: Action): boolean =>
  isSecret(action) && PASSWORD_FIELD.test(action.secret ?? "");

// The session is older than the recording: a cookie or a token was sent that no answer had given, and no password was typed.
export const isSignedInBefore = (
  steps: Step[],
  links: Link[],
  actions: Action[]
): boolean => {
  if (actions.some(isPassword)) {
    return false;
  }
  const isLinked = (index: number, at: number): boolean =>
    links.some(
      (link) =>
        link.toStep === index && link.where === "header" && link.at === at
    );
  return (
    cookieNote(steps) !== "" ||
    steps.some(
      ({ headers, leftOut }, index) =>
        !leftOut &&
        headers.some(
          ({ name }, at) =>
            /^authorization$/iu.test(name) && !isLinked(index, at)
        )
    )
  );
};

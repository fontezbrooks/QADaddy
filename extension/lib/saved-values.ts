// Pure: the file that holds the recorded values of the secrets that the collection for Postman and Bruno names as variables without a
// value. The collection never holds a found secret, so the panel's Save values gives them in this file, a Postman environment that
// Postman, newman (-e) and Bruno import. The scripts of the panel hold their values themselves and do not read it.

import type { Plan } from "./types.ts";

/**
 * Postman and Bruno fill in {{name}} in a value of the environment, Bruno also from the environment of the computer ({{process.env.HOME}}).
 * The collection writes no "{" before a variable that could join one, so a value is safe unless it has two braces in a row, or a brace at its
 * start or end that a recorded text beside it could complete.
 */
const MAKES_VARIABLE = /\{\{|\}\}|^[{}]|[{}]$/u;

/**
 * The variables of `plan` that must have a value: the secrets a script without them asks for. `kept` are those with the recorded value,
 * `leftOut` the names of those whose value Postman or Bruno would read as a variable: the site could get a value of the runner.
 */
export const savedValues = (
  plan: Plan
): { kept: { name: string; value: string }[]; leftOut: string[] } => {
  const needed = plan.secrets.filter(({ optional }) => !optional);
  return {
    kept: needed
      .filter(({ value }) => !MAKES_VARIABLE.test(value))
      .map(({ name, value }) => ({ name, value })),
    leftOut: needed
      .filter(({ value }) => MAKES_VARIABLE.test(value))
      .map(({ name }) => name),
  };
};

/**
 * The text of the environment called `name` for `values`. Postman and Bruno take a variable of the environment before one of the collection,
 * so the origin of each address (`bases`) is in it too: QADADDY_COOKIE_2 then goes to the BASE_URL_2 of the same file, also in a collection
 * that was made for other origins.
 */
export const valuesFile = (
  name: string,
  bases: { name: string; origin: string }[],
  values: { name: string; value: string }[]
): string =>
  `${JSON.stringify(
    {
      name,
      values: [
        ...bases.map((base) => ({
          key: base.name,
          value: base.origin,
          type: "default",
          enabled: true,
        })),
        ...values.map((one) => ({
          key: one.name,
          value: one.value,
          type: "secret",
          enabled: true,
        })),
      ],
      _postman_variable_scope: "environment",
    },
    null,
    2
  )}\n`;

// Pure: the file that holds the recorded values of the secrets that the collection for Postman and Bruno names as variables without a
// value. The collection never holds a found secret, so the panel's Save values gives them in this file, a Postman environment that
// Postman, newman (-e) and Bruno import. The scripts of the panel hold their values themselves and do not read it.

import type { Plan } from "./types.ts";

/** The variables of `plan` that must have a value and the recorded one of each: the secrets a script without them asks for. */
export const savedValues = (plan: Plan): { name: string; value: string }[] =>
  plan.secrets
    .filter(({ optional }) => !optional)
    .map(({ name, value }) => ({ name, value }));

/**
 * The text of the environment called `name` for `values`, or null when there is none. Postman and Bruno take a variable of the environment
 * before one of the collection, so the origin of each address (`bases`) is in it too: QADADDY_COOKIE_2 then goes to the BASE_URL_2 of the
 * same file, also in a collection that was made for other origins.
 */
export const valuesFile = (
  name: string,
  bases: { name: string; origin: string }[],
  values: { name: string; value: string }[]
): string | null =>
  values.length === 0
    ? null
    : `${JSON.stringify(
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

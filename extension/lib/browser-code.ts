// Pure: one action of a person as Playwright code. browser-test.ts puts it into the steps of the test.

import { ADDRESS_VARIABLE } from "./codegen.ts";
import { textWithIds } from "./records.ts";
import type { Action, Locator } from "./types.ts";

/** An id, and the code that stands for it. */
type IdCode = Parameters<typeof textWithIds>[1][number];

// A file can have an action without its value. The code then says undefined.
export const quote = (text: string | undefined): string =>
  String(JSON.stringify(text));
export const isSecret = ({ secret }: Pick<Action, "secret">): boolean =>
  secret !== undefined && !ADDRESS_VARIABLE.test(secret);

const FINDERS: Record<Locator["by"], (name: string, role: string) => string> = {
  testid: (name) => `getByTestId(${name})`,
  role: (name, role) =>
    `getByRole(${quote(role)}, { name: ${name}, exact: true })`,
  label: (name) => `getByLabel(${name}, { exact: true })`,
  placeholder: (name) => `getByPlaceholder(${name}, { exact: true })`,
  text: (name) => `getByText(${name}, { exact: true })`,
  css: (name) => `locator(${name})`,
};

// Some pages keep a hidden copy of a list, which Playwright would find as well.
const COPIES =
  '[aria-hidden="true"], [aria-hidden="true"] *, [inert], [inert] *';
export const shownCode = ({ isShown }: { isShown?: true }): string =>
  isShown === true ? `.and(page.locator(${quote(`:not(${COPIES})`)}))` : "";
// `ids` are the ids that a name can hold, with their code, see textWithIds().
export const finderCode = (locator: Locator, ids: IdCode[] = []): string =>
  `${FINDERS[locator.by](textWithIds(locator.name, ids), locator.by === "role" ? locator.role : "")}${shownCode(locator)}`;

/** A locator of recorder.ts as Playwright code: page.getByRole("button", { name: "Add", exact: true }) */
export const locatorCode = (locator: Locator, ids?: IdCode[]): string =>
  `page.${finderCode(locator, ids)}${locator.nth === undefined ? "" : `.nth(${locator.nth})`}`;

const optionCode = (text: string | undefined): string =>
  `{ label: ${quote(text)} }`;
const optionsCode = ({
  value,
  values,
}: Pick<Action, "value" | "values">): string =>
  values === undefined
    ? optionCode(value)
    : `[${values.map(optionCode).join(", ")}]`;

export const doneCode = (action: Action, element: string): string => {
  switch (action.kind) {
    case "fill": {
      return isSecret(action)
        ? `fillSecret(${element}, ${action.secret})`
        : `${element}.fill(${action.secret ?? quote(action.value)})`;
    }
    case "select": {
      return `${element}.selectOption(${optionsCode(action)})`;
    }
    case "check": {
      return `${element}.check()`;
    }
    case "uncheck": {
      return `${element}.uncheck()`;
    }
    default: {
      return `${element}.click()`;
    }
  }
};

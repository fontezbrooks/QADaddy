// What an error says, whatever was thrown.

import { expected, isObject } from "../extension/lib/correlate.ts";

// Anything can be thrown, so an error is looked at field by field.
const errorFields = (error: unknown): Record<string, unknown> =>
  expected(isObject(error) ? error : undefined, "an error");
export const codeOf = (error: unknown): string =>
  String(errorFields(error).code);
export const messageOf = (error: unknown): string =>
  String(errorFields(error).message);

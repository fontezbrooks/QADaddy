// The token of the sign-in form at /form-sign-in: the page writes a new one into a hidden field, and the form sends it back once.
// A token is good for one sign-in and for TOKEN_LIFETIME_MS, so a replay must read a fresh one from the page each time.
// Kept on globalThis: the page and the route that takes the form are built as separate modules but run in one server.

import { randomUUID } from "node:crypto";

const TOKEN_LIFETIME_MS = 10 * 60 * 1000;

const store = globalThis as { demoFormTokens?: Map<string, number> };
const tokens = (): Map<string, number> => {
  store.demoFormTokens ??= new Map();
  return store.demoFormTokens;
};

/** A new token for one form. Tokens that ran out are dropped here, so the list stays small. */
export const issueFormToken = (): string => {
  const now = Date.now();
  for (const [token, ends] of tokens()) {
    if (ends <= now) {
      tokens().delete(token);
    }
  }
  const token = randomUUID();
  tokens().set(token, now + TOKEN_LIFETIME_MS);
  return token;
};

/** True once for a token that this server gave out and that has not run out. It cannot be used again. */
export const takeFormToken = (token: string): boolean => {
  const ends = tokens().get(token);
  tokens().delete(token);
  return ends !== undefined && ends > Date.now();
};

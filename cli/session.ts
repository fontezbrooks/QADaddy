// The session that `qadaddy sign-in` saves, in the storageState format of Playwright, and what `qadaddy run` takes from it: the Cookie
// header for each address whose script sends the recorded cookie today, as QADADDY_COOKIE, QADADDY_COOKIE_2 and so on. A variable that is
// set wins. An address that has a cookie jar signs in by itself and gets nothing from here. The file can act as the user: it is written for
// the owner only, and git ignores its folder.

import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import nodePath from "node:path";

import type { PlannedBase } from "../extension/lib/types.ts";
import { codeOf, messageOf } from "./errors.ts";

export const FOLDER = ".qadaddy";
export const SESSION = nodePath.join(FOLDER, "session.json");
const OWNER_ONLY = 0o600;
const SECOND = 1000;
// How `git check-ignore` ends: the file is ignored, or it is not. Anything else means Git cannot say, as outside a repository.
const GIT_IGNORES = 0;
const GIT_SEES = 1;
const GIT_TIME = 10 * SECOND;

export const AGAIN = "Sign in again with qadaddy sign-in.";
const BROKEN = `${SESSION} is not a session that qadaddy sign-in saved. Remove it, then sign in with qadaddy sign-in.`;
const FOREIGN = `${SESSION} is not a session that qadaddy sign-in saved, so it is not written over. Remove it first.`;

/** What is used of a cookie in a storageState file. `expires` is in seconds, and -1 for one that ends with the browser. */
export interface SavedCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number;
}
/** An address of a script: its variable, the recorded origin and the variable of its recorded cookie, or null when it has a jar. */
export type Address = Pick<PlannedBase, "name" | "origin" | "cookie">;
/** What a run takes from the session: the variables and the lines that say so. */
export interface FromSession {
  env: Record<string, string>;
  lines: string[];
}

/** The fields of a JSON object, or none for any other value. */
const fieldsOf = (value: unknown): Map<string, unknown> =>
  new Map(
    typeof value === "object" && value !== null ? Object.entries(value) : []
  );

const isCookie = (value: unknown): value is SavedCookie => {
  const fields = fieldsOf(value);
  return (
    ["name", "value", "domain", "path"].every(
      (key) => typeof fields.get(key) === "string"
    ) && typeof fields.get("expires") === "number"
  );
};

const cookiesOf = (state: unknown): SavedCookie[] => {
  const cookies = fieldsOf(state).get("cookies");
  if (!Array.isArray(cookies) || !cookies.every(isCookie)) {
    throw new Error(BROKEN);
  }
  return cookies;
};

/** The cookies of the saved session, or null when there is none. Throws when the file is not one that sign-in wrote. */
export const readSession = (): SavedCookie[] | null => {
  let text: string;
  try {
    text = readFileSync(SESSION, "utf-8");
  } catch (error) {
    if (codeOf(error) === "ENOENT") {
      return null;
    }
    throw new Error(`${SESSION} could not be read: ${messageOf(error)}`, {
      cause: error,
    });
  }
  try {
    return cookiesOf(JSON.parse(text));
  } catch {
    throw new Error(BROKEN);
  }
};

/** The path of the saved session, for the tests of a run to load, or undefined when there is none. usedSession() checks the file. */
export const sessionPath = (): string | undefined =>
  existsSync(SESSION) ? SESSION : undefined;

// As a browser does: a domain with a dot in front is also of its subdomains, one without is of that host only.
const isFor = (domain: string, host: string): boolean =>
  domain.startsWith(".")
    ? host === domain.slice(1) || host.endsWith(domain)
    : host === domain;

/** The Cookie header that a browser would send to this address: the cookies of its host that have not run out, the longest path first. */
export const cookieHeader = (
  cookies: SavedCookie[],
  address: string,
  now: number
): string => {
  const { hostname } = new URL(address);
  return cookies
    .filter(
      ({ domain, expires }) =>
        isFor(domain, hostname) && (expires === -1 || expires * SECOND > now)
    )
    .toSorted((one, other) => other.path.length - one.path.length)
    .map(({ name, value }) => `${name}=${value}`)
    .join("; ");
};

/** What the session gives one address of one recording: `header` is '' when none of its cookies is for that address. */
interface Found {
  file: string;
  name: string;
  cookie: string;
  header: string;
}

// All tests of a run read the same variables. So a variable comes from the session only when it gives each recording that reads it the
// same cookies: a cookie of one site must not become the one of another recording, also not in place of its recorded cookie.
const isShared = (found: Found[], { cookie, header }: Found): boolean =>
  header !== "" &&
  found.every((other) => other.cookie !== cookie || other.header === header);

const lineOf = (found: Found[], one: Found): string => {
  if (one.header === "") {
    return `${one.file}: The saved session in ${SESSION} has no cookie for ${one.name} that has not run out. ${AGAIN}`;
  }
  return isShared(found, one)
    ? `${one.file}: ${one.cookie} comes from the saved session in ${SESSION}.`
    : `${one.file}: ${one.cookie} is not taken from the saved session: another recording of this run sends it to another site. Run them one at a time.`;
};

/**
 * The variables of the recorded cookies that the session gives, for the tests of a run, and a line for each. Only a variable that is not
 * set is given: an empty one counts as not set, as GitHub Actions gives '' for a secret that is not set.
 */
export const fromSession = (
  tests: { file: string; addresses: Address[] }[],
  cookies: SavedCookie[],
  env: NodeJS.ProcessEnv,
  now: number
): FromSession => {
  const found = tests.flatMap(({ file, addresses }) =>
    addresses.flatMap(({ name, origin, cookie }): Found[] =>
      cookie === null || env[cookie]
        ? []
        : [
            {
              file,
              name,
              cookie,
              header: cookieHeader(cookies, env[name] || origin, now),
            },
          ]
    )
  );
  return {
    env: Object.fromEntries(
      found
        .filter((one) => isShared(found, one))
        .map(({ cookie, header }) => [cookie, header])
    ),
    lines: found.map((one) => lineOf(found, one)),
  };
};

export const SESSION_REFUSED = `The tests sent the saved session of ${SESSION}. If the server refused it with 401 or 403, it has run out: sign in again with qadaddy sign-in.`;
export const BROWSER_SESSION_REFUSED = `If a page of the clicks test asked to sign in, or the server refused it with 401 or 403, the saved session of ${SESSION} has run out: sign in again with qadaddy sign-in.`;

/**
 * What the saved session gives the tests of a run, as variables, and whether a test uses it. Throws when the file is not one that sign-in
 * wrote. The browser test reads no cookie variable, so it gets none, and its file is read, and used, only when a test loads it as
 * storageState. The Playwright test loads it too, but each of its calls sends a Cookie header of its own, so it uses the session only
 * through the variables.
 */
export const usedSession = (
  tests: { file: string; addresses: Address[]; isSessionLoaded?: boolean }[],
  isBrowser: boolean
): FromSession & { isUsed: boolean } => {
  const isRead =
    !isBrowser || tests.some(({ isSessionLoaded }) => isSessionLoaded);
  const cookies = isRead ? readSession() : null;
  if (cookies === null || isBrowser) {
    return { env: {}, lines: [], isUsed: cookies !== null };
  }
  const given = fromSession(tests, cookies, process.env, Date.now());
  return { ...given, isUsed: Object.keys(given.env).length > 0 };
};

/**
 * Whether Git ignores the session file, asked in the current folder: null when Git cannot say. Git itself weighs every rule, also a later
 * `!` line, `.git/info/exclude` and the person's own ignore file. `--no-index` judges a file that was added by force by the rules too.
 */
const isIgnoredByGit = (): boolean | null => {
  const { status } = spawnSync(
    "git",
    // with / also on Windows, as Git reads it
    ["check-ignore", "--quiet", "--no-index", "--", `${FOLDER}/session.json`],
    { stdio: "ignore", timeout: GIT_TIME }
  );
  if (status === GIT_IGNORES) {
    return true;
  }
  return status === GIT_SEES ? false : null;
};

/** Adds the folder to the .gitignore of the current folder, unless Git already ignores the session. */
export const ignoreInGit = (): void => {
  const file = ".gitignore";
  const ignored = isIgnoredByGit();
  if (ignored === true) {
    return;
  }
  const text = existsSync(file) ? readFileSync(file, "utf-8") : "";
  // With no answer from Git, as outside a repository, the line is added once.
  if (ignored === null && text.split(/\r?\n/u).includes(`${FOLDER}/`)) {
    return;
  }
  // A link could lead to any file of the computer.
  if (lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error(
      `${file} is a link, and qadaddy writes through none. Add the line ${FOLDER}/ to it yourself, then sign in again.`
    );
  }
  const start = text === "" || text.endsWith("\n") ? "" : "\n";
  writeFileSync(file, `${text}${start}${FOLDER}/\n`);
};

/**
 * Whether there is something in the place, which must then be a folder or a file of its own: not a link, which could lead out of the
 * folder. Throws for anything else.
 */
const isThere = (place: string, kind: "folder" | "file"): boolean => {
  const found = lstatSync(place, { throwIfNoEntry: false });
  if (found === undefined) {
    return false;
  }
  if (kind === "folder" ? found.isDirectory() : found.isFile()) {
    return true;
  }
  const what = found.isSymbolicLink() ? "a link" : "something else";
  throw new Error(
    `${place} is ${what}, not a ${kind} that qadaddy made. Remove it first.`
  );
};

/** Whether the file reads as the storageState of Playwright, as sign-in saves it. One that cannot be read is not. */
const isSaved = (): boolean => {
  try {
    const fields = fieldsOf(JSON.parse(readFileSync(SESSION, "utf-8")));
    return ["cookies", "origins"].every((key) =>
      Array.isArray(fields.get(key))
    );
  } catch {
    return false;
  }
};

/** Throws when sign-in would write through a link, or over a file that it did not make. A session that it saved is replaced. */
export const checkSessionPlace = (): void => {
  isThere(FOLDER, "folder");
  isThere(nodePath.join(FOLDER, ".gitignore"), "file");
  if (isThere(SESSION, "file") && !isSaved()) {
    throw new Error(FOREIGN);
  }
};

/** Writes the session for the owner only, into the folder, which keeps itself out of git too. */
export const writeSession = (state: unknown): void => {
  // again, as the place can have changed while the window was open
  checkSessionPlace();
  mkdirSync(FOLDER, { recursive: true });
  const own = nodePath.join(FOLDER, ".gitignore");
  if (!existsSync(own)) {
    writeFileSync(own, "*\n");
  }
  writeFileSync(SESSION, `${JSON.stringify(state, null, 2)}\n`, {
    mode: OWNER_ONLY,
  });
  // the mode above is only for a new file
  chmodSync(SESSION, OWNER_ONLY);
};

// Runs a script with a clean-up against the site of clean-up-site.ts, and says what the person and the site saw.

import { execFile, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { text as textOf } from "node:stream/consumers";
import { promisify } from "node:util";

import { GENERATORS, chainOf } from "../lib/recording.ts";
import type { Entry } from "../lib/types.ts";
import { makeSite } from "./clean-up-site.ts";
import type { Rules, Site, SiteCall } from "./clean-up-site.ts";
import {
  closeServer,
  endOf,
  get,
  listening,
  portOf,
  stringOf,
} from "./helpers.ts";
import { answer, play } from "./stand-in.ts";
import { typedOf, typing } from "./unique-shared.ts";
import type { Language } from "./unique-shared.ts";

/** `failure` is what says that the chain failed, `said` is all that was said, and `printed` is the result. */
export interface Ran {
  isPassed: boolean;
  code: unknown;
  said: string;
  failure: string;
  printed: string;
  calls: string[];
  sent: SiteCall[];
  left: string[];
}

/** The script in which the steps with these numbers run as clean-up. With undefined the generator gets no such option. */
export const cleaningScript = (
  language: Language,
  entries: Entry[],
  numbers: number[] | undefined,
  ticked: string[] = []
): string => {
  const { steps, activeLinks } = chainOf({
    entries,
    origins: [],
    untickedLinks: [],
  });
  return GENERATORS[language](steps, activeLinks, {
    typed: typedOf(entries, typing(...ticked), ticked),
    ...(numbers === undefined
      ? {}
      : { cleanUp: numbers.map((number) => number - 1) }),
  });
};

// ---------- the local site ----------

const open: (() => unknown)[] = [];

/** Serves a site. `before` can hold a call back, and `after` its answer. */
export const serve = async (
  site: Site,
  {
    before,
    after,
  }: Partial<Record<"before" | "after", (call: string) => unknown>> = {}
): Promise<string> => {
  const server: Server & { closeAllConnections: () => void } = createServer(
    async (request, response) => {
      const text = await textOf(request);
      const { method = "", url = "", headers } = request;
      const [path = ""] = url.split("?");
      await before?.(`${method} ${path}`);
      const { status, body, cookie } = site.reply({
        method,
        path,
        headers,
        text,
      });
      await after?.(`${method} ${path}`);
      response
        .writeHead(status, cookie === undefined ? {} : { "Set-Cookie": cookie })
        .end(JSON.stringify(body));
    }
  );
  await listening(server);
  open.push(() => closeServer(server));
  return `http://127.0.0.1:${portOf(server)}`;
};

/** A folder of its own for a script, with an empty one for its temporary files. */
export const makeFolder = (): string => {
  const dir = mkdtempSync(nodePath.join(tmpdir(), "qadaddy-clean-up-"));
  open.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
/** Closes the sites and deletes the folders of a test. */
export const stopSites = async (): Promise<void> => {
  for (const close of open.splice(0)) {
    await close();
  }
};

// ---------- running ----------

const start = async (
  program: string,
  script: string,
  rules: Rules
): Promise<Ran> => {
  const site = makeSite(rules);
  const base = await serve(site);
  const dir = makeFolder();
  const file = nodePath.join(dir, "script.mts");
  writeFileSync(file, script);
  const ended: unknown = await endOf(
    promisify(execFile)(program, [file], {
      cwd: dir,
      env: { PATH: process.env.PATH, TMPDIR: dir, BASE_URL: base },
    })
  );
  const said = stringOf(get(ended, "stderr"), "its messages");
  const code = get(ended, "code");
  return {
    isPassed: code === 0,
    code,
    said,
    failure: said,
    printed: stringOf(get(ended, "stdout"), "its output"),
    calls: site.calls,
    sent: site.sent,
    left: site.left(),
  };
};

interface Playing {
  timeout?: number;
  over?: Promise<unknown>;
  before?: (path: string) => unknown;
}
/** Plays a Playwright test on the stand-in. */
export const played = (
  script: string,
  site: Site,
  { before, ...options }: Playing = {}
) =>
  play(script, {
    ...options,
    reply: async ({ method, url, headers, data }) => {
      const path = new URL(url).pathname;
      const { status, body } = site.reply({
        method,
        path,
        headers,
        text: typeof data === "object" ? JSON.stringify(data) : String(data),
      });
      await before?.(path);
      return answer(status, body);
    },
  });

const textOfError = (error: unknown): string =>
  error === null ? "" : `${stringOf(get(error, "message"), "the message")}\n`;
const playTest = async (script: string, rules: Rules): Promise<Ran> => {
  const site = makeSite(rules);
  const printed: string[] = [];
  const { log } = console;
  console.log = (line: string) => printed.push(line);
  try {
    const { error, hookError } = await played(script, site);
    return {
      isPassed: error === null && hookError === null,
      code: null,
      said: `${printed.join("\n")}${textOfError(error)}${textOfError(hookError)}`,
      failure: textOfError(error),
      printed: printed.join("\n"),
      calls: site.calls,
      sent: site.sent,
      left: site.left(),
    };
  } finally {
    console.log = log;
  }
};

/** Runs the script of these calls, in which the steps `numbers` are the clean-up. `ticked` are the typed values that get an ending. */
export const run = (
  language: Language,
  entries: Entry[],
  numbers: number[],
  rules: Rules = {},
  ticked: string[] = []
): Promise<Ran> => {
  const script = cleaningScript(language, entries, numbers, ticked);
  if (language === "playwright") {
    return playTest(script, rules);
  }
  return start(language === "bash" ? "bash" : process.execPath, script, rules);
};

const missingTools = ["bash", "curl", "jq"].filter(
  (tool) => spawnSync(tool, ["--version"]).error !== undefined
);
export const skipOf = (language: Language): string | false =>
  language === "bash" && missingTools.length > 0
    ? `needs ${missingTools.join(", ")}`
    : false;

// The scripts with ticked values, run twice each against a local site that takes a name only once. The bash and the TypeScript script are
// started as a person starts them, and the Playwright test runs on the stand-in for Playwright.

import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { text as textOf } from "node:stream/consumers";
import { after, before, beforeEach, test } from "node:test";
import { promisify } from "node:util";

import { formFields, parseJson } from "../lib/correlate.ts";
import { API } from "./action-events.ts";
import { endOf, get, itemAt, listening, portOf, stringOf } from "./helpers.ts";
import { answer, play } from "./stand-in.ts";
import {
  EVERYWHERE,
  LANGUAGES,
  MAIL,
  NAME,
  NOTE,
  SLUG,
  TAGGED,
  TYPED,
  UUID,
  call,
  scriptOf,
  typing,
} from "./unique-shared.ts";
import type { Language } from "./unique-shared.ts";

/** A call as the site understood it: its path and its values without their encoding. */
interface Got {
  path: string;
  body: unknown;
}
interface Ran {
  isPassed: boolean;
  said: string;
  got: Got[];
}

const ENDING = /qadaddy-[0-9a-f]{6}(?![0-9a-f])/gu;

let server: Server;
let base = "";
let dir = "";
let got: Got[] = [];
let names = new Set<string>();

/** What the site understands and answers. A name that it has is refused with 409. */
const siteAnswer = (
  url: string,
  type: string,
  text: string
): [status: number, body: unknown] => {
  const { pathname, search } = new URL(url, API);
  const headers = [{ name: "Content-Type", value: type }];
  const fields = formFields({ headers, body: text })?.fields;
  const body =
    fields === undefined
      ? parseJson(text)
      : Object.fromEntries(fields.map(({ name, value }) => [name, value]));
  got = [...got, { path: decodeURIComponent(pathname + search), body }];
  if (pathname !== "/rooms" || text === "") {
    return [200, {}];
  }
  const name = stringOf(get(body, "name"), "the name");
  if (names.has(name)) {
    return [409, { error: "This name is taken." }];
  }
  names = new Set([...names, name]);
  return [200, { id: UUID, name }];
};

before(async () => {
  server = createServer(async (request, response) => {
    const text = await textOf(request);
    const [status, body] = siteAnswer(
      request.url ?? "",
      request.headers["content-type"] ?? "",
      text
    );
    response.writeHead(status).end(JSON.stringify(body));
  });
  await listening(server);
  base = `http://127.0.0.1:${portOf(server)}`;
  dir = mkdtempSync(nodePath.join(tmpdir(), "qadaddy-unique-"));
});
beforeEach(() => {
  got = [];
  names = new Set();
});
after(() => {
  rmSync(dir, { recursive: true, force: true });
  server.close();
  server.closeAllConnections();
});

const start = async (program: string, script: string): Promise<Ran> => {
  const file = nodePath.join(dir, "script.mts");
  writeFileSync(file, script);
  const ended: unknown = await endOf(
    promisify(execFile)(program, [file], {
      cwd: dir,
      env: { PATH: process.env.PATH, BASE_URL: base },
    })
  );
  return {
    isPassed: get(ended, "code") === 0,
    said: stringOf(get(ended, "stderr"), "its messages"),
    got,
  };
};
const playTest = async (script: string): Promise<Ran> => {
  const said: string[] = [];
  const { log } = console;
  console.log = (line: string) => said.push(line);
  try {
    const { error } = await play(script, {
      reply: ({ url, headers, data }) =>
        answer(
          ...siteAnswer(
            url,
            String(headers["Content-Type"] ?? ""),
            typeof data === "object" ? JSON.stringify(data) : String(data ?? "")
          )
        ),
    });
    return { isPassed: error === null, said: said.join("\n"), got };
  } finally {
    console.log = log;
  }
};
const run = async (language: Language, script: string): Promise<Ran> => {
  got = [];
  if (language === "playwright") {
    return await playTest(script);
  }
  return await start(language === "bash" ? "bash" : process.execPath, script);
};

const missingTools = ["bash", "curl", "jq"].filter(
  (tool) => spawnSync(tool, ["--version"]).error !== undefined
);
const skipOf = (language: Language): string | false =>
  language === "bash" && missingTools.length > 0
    ? `needs ${missingTools.join(", ")}`
    : false;

/** What the site must get when the ending of the run is `end`. */
const wanted = (end: string): Got[] => [
  { path: `/free?name=${NAME} ${end}&size=4`, body: undefined },
  {
    path: "/rooms",
    body: {
      name: `${NAME} ${end}`,
      seats: 12,
      more: {
        note: `${NOTE} ${end}`,
        tags: ["by the page", `${NAME} ${end}`],
      },
      slug: `${SLUG}-${end}`,
      owner: `jane+${end}@example.com`,
      copy: `jane+work-${end}@example.com`,
    },
  },
  {
    path: "/log",
    body: { room: `${NAME} ${end}`, to: `jane+${end}@example.com`, x: "1" },
  },
  { path: "/upload", body: { room: `${NAME} ${end}`, note: "by the page" } },
  { path: `/rooms/${NAME} ${end}/seats?room=${UUID}`, body: undefined },
  {
    path: `/rooms?filter=name eq '${NAME} ${end}' or owner eq 'jane+${end}@example.com'`,
    body: undefined,
  },
  {
    path: "/graphql",
    body: { query: `mutation { open(name: "${NAME} ${end}") { id } }` },
  },
  { path: `/rooms/${UUID}`, body: undefined },
];

for (const language of LANGUAGES) {
  const skip = skipOf(language);

  test(
    `${language}: each place of a value gets the same ending, another one in the next run, and the rest arrives as recorded`,
    { skip },
    async () => {
      const script = scriptOf(language, EVERYWHERE, typing(...TYPED), TYPED);
      const runs = [await run(language, script), await run(language, script)];

      const ends = runs.map(({ said, isPassed, got: sent }) => {
        const found = said.match(ENDING) ?? [];
        assert.equal(found.length, 1, `printed once: ${said}`);
        assert.ok(isPassed, said);
        assert.deepEqual(sent, wanted(itemAt(found, 0)));
        return found[0];
      });
      assert.notEqual(ends[0], ends[1]);
    }
  );

  test(
    `${language}: a name that must be unique fails the second run without the tick, and passes with it`,
    { skip },
    async () => {
      const entries = [call(1, "POST", "/rooms", { body: { name: NAME } })];
      const outcomes = async (ticked: string[]): Promise<boolean[]> => {
        const script = scriptOf(language, entries, typing(NAME), ticked);
        const first = await run(language, script);
        const second = await run(language, script);
        return [first.isPassed, second.isPassed];
      };

      assert.deepEqual(await outcomes([]), [true, false]);
      assert.deepEqual(await outcomes([NAME]), [true, true]);
    }
  );
}

test("the recording has the values that this file looks for", () => {
  assert.deepEqual(TYPED, [NAME, NOTE, SLUG, MAIL, TAGGED]);
});

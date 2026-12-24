// The recorded Accept header, in each kind of script that sends the calls itself. The site here answers JSON only when Accept
// asks for JSON by name, and a page otherwise. The bash and the TypeScript script are started as a person starts them, against a
// local server. The Playwright and the refusal test run against stand-ins.

import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { promisify } from "node:util";

import { isHardCodedHeader } from "../lib/codegen.ts";
import {
  GENERATORS,
  browserTest,
  chainOf,
  fromHar,
  refusalTest,
} from "../lib/recording.ts";
import type { Entry, Recording } from "../lib/types.ts";
import {
  get,
  itemAt,
  messageOf,
  portOf,
  stringOf,
  listening,
  endOf,
} from "./helpers.ts";
import {
  API,
  MAKE,
  READ,
  REFUSE,
  SIGN_IN,
  UUID,
  recordingOf,
  runNotes,
} from "./refusal-recordings.ts";
import { answer, play } from "./stand-in.ts";

// what axios sends
const JSON_FIRST = "application/json, text/plain, */*";
const PAGE = "<!doctype html><h1>Notes</h1>";
const CHAIN = [SIGN_IN, MAKE, READ];
// the file that a command in a marker value would make
const RAN = "ran-a-command";

/** The entries, each with this Accept header. Without one when `value` is undefined. */
const withAccept = (
  entries: Entry[],
  value: string | undefined,
  name = "Accept"
): Entry[] =>
  entries.map((entry) => ({
    ...entry,
    request: {
      ...entry.request,
      headers: [
        ...(value === undefined ? [] : [{ name, value }]),
        ...(entry.request.headers ?? []),
      ],
    },
  }));

const asksForJson = (accept: unknown): boolean =>
  /application\/json/u.test(String(accept));
const notesAnswer = (
  method: string,
  path: string
): [status: number, body: unknown] => {
  if (path === "/login") {
    return [200, { accessToken: "token-of-this-run-0001" }];
  }
  return method === "POST"
    ? [201, { id: UUID }]
    : [200, { id: UUID, text: "hi" }];
};
/** The answer of the site: the notes API as JSON, or a page with the same status. */
const siteAnswer = (
  method: string,
  path: string,
  accept: unknown
): { status: number; body: string } => {
  const [status, value] = notesAnswer(method, path);
  return { status, body: asksForJson(accept) ? JSON.stringify(value) : PAGE };
};

// ---------- each kind of script, run ----------

/** What a script did: whether it passed, what it said, and the Accept header of each call that it sent. */
interface Ran {
  isPassed: boolean;
  said: string;
  accepts: unknown[];
}

let server: Server;
let base = "";
let dir = "";
let accepts: unknown[] = [];

before(async () => {
  server = createServer((request, response) => {
    const { method = "", url = "", headers } = request;
    accepts = [...accepts, headers.accept];
    const { status, body } = siteAnswer(method, url, headers.accept);
    request.resume().on("end", () => response.writeHead(status).end(body));
  });
  await listening(server);
  base = `http://127.0.0.1:${portOf(server)}`;
  dir = mkdtempSync(nodePath.join(tmpdir(), "qadaddy-accept-"));
});

beforeEach(() => {
  accepts = [];
  rmSync(nodePath.join(dir, RAN), { force: true });
});

after(() => {
  rmSync(dir, { recursive: true, force: true });
  server.close();
  server.closeAllConnections();
});

const scriptOf = (
  language: keyof typeof GENERATORS,
  entries: Entry[]
): string => {
  const { steps, activeLinks } = chainOf(recordingOf(entries));
  return GENERATORS[language](steps, activeLinks);
};

/** Starts a script in `dir`, so that a command that got out of its quotes leaves its file there. */
const start = async (program: string, script: string): Promise<Ran> => {
  // bash does not look at the name
  const file = nodePath.join(dir, `${randomUUID()}.mts`);
  writeFileSync(file, script);
  const env = { PATH: process.env.PATH, BASE_URL: base, QADADDY_PASSWORD: "a" };
  const ended: unknown = await endOf(
    promisify(execFile)(program, [file], {
      cwd: dir,
      env,
    })
  );
  const isPassed =
    get(ended, "code") === 0 &&
    stringOf(get(ended, "stdout"), "its output").includes('"hi"');
  return {
    isPassed,
    said: stringOf(get(ended, "stderr"), "its errors"),
    accepts,
  };
};

const playTest = async (script: string): Promise<Ran> => {
  const { sent, error } = await play(script, {
    env: { QADADDY_PASSWORD: "a" },
    reply: ({ method, url, headers }) => {
      const { status, body } = siteAnswer(
        method,
        new URL(url).pathname,
        headers.Accept
      );
      return answer(status, body);
    },
  });
  return {
    isPassed: error === null,
    said: error === null ? "" : messageOf(error),
    accepts: sent.map(({ headers }) => headers.Accept),
  };
};

/** The refusal test, on a site that sends a call without sign-in on to the sign-in page when it does not ask for JSON. */
const playRefusals = async (entries: Entry[]): Promise<Ran> => {
  const { sent, problems } = await runNotes(
    entries,
    (call, kind) =>
      asksForJson(call.headers.Accept)
        ? REFUSE(call, kind)
        : { status: 302, location: "/login" },
    {
      real: ({ headers }) =>
        asksForJson(headers.Accept) ? undefined : { status: 200, body: PAGE },
    }
  );
  return {
    isPassed: problems.length === 0,
    said: problems.join("\n"),
    accepts: sent.map(({ headers }) => headers.Accept),
  };
};

const missingTools = ["bash", "curl", "jq"].filter(
  (tool) => spawnSync(tool, ["--version"]).error !== undefined
);

/** `sha256` is the hash of the text for CHAIN without an Accept header, made by the code from before a script sent one, and again for the prefix QADADDY_. */
interface Kind {
  textOf: (entries: Entry[]) => string;
  run: (entries: Entry[]) => Promise<Ran>;
  sha256: string;
  skip: string | false;
}
const KINDS: Record<string, Kind> = {
  bash: {
    textOf: (entries) => scriptOf("bash", entries),
    run: (entries) => start("bash", scriptOf("bash", entries)),
    sha256: "be5165ca394a30a0771b7de3d4a5bbc2a335439615840b375500a04cecc6cae6",
    skip: missingTools.length > 0 ? `needs ${missingTools.join(", ")}` : false,
  },
  TypeScript: {
    textOf: (entries) => scriptOf("typescript", entries),
    run: (entries) => start(process.execPath, scriptOf("typescript", entries)),
    sha256: "9a25d890e0e984e57a717bc85a574ed729110c54022958178153699658a6257b",
    skip: false,
  },
  Playwright: {
    textOf: (entries) => scriptOf("playwright", entries),
    run: (entries) => playTest(scriptOf("playwright", entries)),
    sha256: "deab2f9e6d5e5f6b75c683297b80d28e5ea36ad1cf5fb19d393b52e86d300f39",
    skip: false,
  },
  refusal: {
    textOf: (entries) => refusalTest(recordingOf(entries)).text,
    run: playRefusals,
    sha256: "ee873bf0d7c99a8a9a155dfd72c83da2f5b79136843583804dc5af43807fe05e",
    skip: false,
  },
};

// ---------- values that could get out of a string, and values that the scripts cannot send alike ----------

const SENT: Record<string, string> = {
  "a single quote": `application/json;a=';touch ${RAN};'`,
  "a double quote": `application/json;a=";touch ${RAN};"`,
  "a backtick": `application/json;a=\`touch ${RAN}\``,
  "a command in $()": `application/json;a=$(touch ${RAN})`,
  "a template expression": `application/json;a=\${process.exit(7)}`,
  "a backslash": `application/json;a=\\';touch ${RAN};\\";\\`,
  "the end of a comment": `application/json;a=*/touch ${RAN}//`,
};
const LEFT_OUT: Record<string, string> = {
  "a line end": `application/json\ntouch ${RAN}\n`,
  "a line end and a header of its own": "application/json\r\nX-Role: admin",
  "U+2028": `application/json\u2028touch ${RAN}//\u2028`,
  "U+2029": `application/json\u2029touch ${RAN}//\u2029`,
  "a letter that is not ASCII": "application/json;a=é",
  "no text": "",
  "only a space": " ",
};

for (const [kind, { textOf, run, sha256, skip }] of Object.entries(KINDS)) {
  test(
    `${kind}: each call sends its recorded Accept, so the script passes on a site that answers JSON only when asked for it`,
    { skip },
    async () => {
      const {
        isPassed,
        said,
        accepts: sent,
      } = await run(withAccept(CHAIN, JSON_FIRST));

      assert.ok(isPassed, said);
      assert.ok(sent.length >= CHAIN.length);
      assert.deepEqual([...new Set(sent)], [JSON_FIRST]);
    }
  );

  test(
    `${kind}: each call sends its own Accept, and not that of another call`,
    { skip },
    async () => {
      const values = [
        JSON_FIRST,
        "application/json;v=2",
        "application/json;v=3",
      ];
      const entries = CHAIN.flatMap((entry, index) =>
        withAccept([entry], itemAt(values, index))
      );

      const { isPassed, said, accepts: sent } = await run(entries);

      assert.ok(isPassed, said);
      assert.deepEqual([...new Set(sent)].toSorted(), values.toSorted());
    }
  );

  test(`${kind}: without a recorded Accept, and with "*/*", the text is byte for byte the one from before a script sent the header`, () => {
    const texts = [undefined, "*/*", " */* "].map((value) =>
      textOf(withAccept(CHAIN, value))
    );

    assert.deepEqual(
      texts.map((script) => createHash("sha256").update(script).digest("hex")),
      [sha256, sha256, sha256]
    );
  });

  for (const [what, value] of Object.entries(SENT)) {
    test(
      `${kind}: an Accept with ${what} is sent as it was recorded, and runs nothing`,
      { skip },
      async () => {
        const {
          isPassed,
          said,
          accepts: sent,
        } = await run(withAccept(CHAIN, value));

        assert.ok(isPassed, said);
        assert.deepEqual([...new Set(sent)], [value]);
        assert.equal(existsSync(nodePath.join(dir, RAN)), false);
      }
    );
  }

  for (const [what, value] of Object.entries(LEFT_OUT)) {
    test(`${kind}: an Accept with ${what} is left out, so the script is the one without it`, () => {
      assert.equal(textOf(withAccept(CHAIN, value)), textOf(CHAIN));
    });
  }
}

// The hashes are from the code before a script sent the header, and made again for the prefix QADADDY_. Those of its refusal and its browser test are in baseline.json.
test('a file that an older QADaddy saved, with "*/*" or no Accept in each call, gives the scripts that it gave then', () => {
  const { steps, activeLinks } = chainOf(
    fromHar(
      readFileSync(
        new URL("saved/share-with-clicks.har.json", import.meta.url),
        "utf-8"
      )
    )
  );

  const hashes = Object.fromEntries(
    // That QADaddy wrote no load test.
    Object.entries(GENERATORS)
      .filter(([language]) => language !== "k6")
      .map(([language, generate]) => [
        language,
        createHash("sha256").update(generate(steps, activeLinks)).digest("hex"),
      ])
  );

  assert.deepEqual(hashes, {
    typescript:
      "99bdc0d72c48977c8a871983e5b0939af868f105344840ed2916cd4e16670ccd",
    bash: "1d6581e1879498be08a4d2a71ef741d525f19eff372d6af9ebcd5b2cacbe6775",
    playwright:
      "0e1d5768b1b57116d69237f43fcd09b7dbf28a522910500bd571eacb24ebe84a",
  });
});

test("an Accept that was recorded in small letters, as HTTP/2 has it, is sent too", () => {
  const script = scriptOf(
    "bash",
    withAccept([READ], "application/json", "accept")
  );

  assert.ok(script.includes("-H 'accept: application/json'"), script);
});

const visit = (entries: Entry[]): Recording => ({
  ...recordingOf(entries),
  actions: [{ kind: "open", page: `${API}/`, at: "2026-12-14T18:00:00.000Z" }],
});

test("the browser test is the same with and without a recorded Accept: there the page sends it", () => {
  assert.equal(
    browserTest(visit(withAccept(CHAIN, JSON_FIRST))).text,
    browserTest(visit(CHAIN)).text
  );
});

test("the panel counts Accept among the headers that a script sends as recorded", () => {
  assert.deepEqual(
    ["Accept", "accept", "Accept-Language"].map((name) =>
      isHardCodedHeader({ name, value: "de" })
    ),
    [true, true, false]
  );
});

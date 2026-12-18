// The recorded Accept header, in each kind of script that sends the calls itself. The site here answers JSON only when Accept
// asks for JSON by name, and a page otherwise. The bash and the TypeScript script are started as a person starts them, against a
// local server. The Playwright and the refusal test run against stand-ins.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { isHardCodedHeader } from '../lib/codegen.ts';
import { GENERATORS, browserTest, chainOf, fromHar, refusalTest } from '../lib/recording.ts';
import type { Entry, Recording } from '../lib/types.ts';
import { get, itemAt, messageOf, portOf, text } from './helpers.ts';
import { API, MAKE, READ, REFUSE, SIGN_IN, UUID, recordingOf, runNotes } from './refusal-recordings.ts';
import { answer, play } from './stand-in.ts';

const JSON_FIRST = 'application/json, text/plain, */*'; // what axios sends
const PAGE = '<!doctype html><h1>Notes</h1>';
const CHAIN = [SIGN_IN, MAKE, READ];
const RAN = 'ran-a-command'; // the file that a command in a marker value would make

/** The entries, each with this Accept header. Without one when `value` is undefined. */
const withAccept = (entries: Entry[], value: string | undefined, name = 'Accept'): Entry[] => entries.map((entry) => ({
  ...entry, request: { ...entry.request, headers: [...(value === undefined ? [] : [{ name, value }]), ...(entry.request.headers ?? [])] },
}));

const asksForJson = (accept: unknown): boolean => /application\/json/.test(String(accept));
/** The answer of the site: the notes API as JSON, or a page with the same status. */
function siteAnswer(method: string, path: string, accept: unknown): { status: number; body: string } {
  const [status, value]: [number, unknown] = path === '/login' ? [200, { accessToken: 'token-of-this-run-0001' }] : method === 'POST' ? [201, { id: UUID }] : [200, { id: UUID, text: 'hi' }];
  return { status, body: asksForJson(accept) ? JSON.stringify(value) : PAGE };
}

// ---------- each kind of script, run ----------

/** What a script did: whether it passed, what it said, and the Accept header of each call that it sent. */
interface Ran { isPassed: boolean; said: string; accepts: unknown[] }

let server: Server;
let base = '';
let dir = '';
let accepts: unknown[] = [];

before(async () => {
  server = createServer((request, response) => {
    const { method = '', url = '', headers } = request;
    accepts = [...accepts, headers.accept];
    const { status, body } = siteAnswer(method, url, headers.accept);
    request.resume().on('end', () => response.writeHead(status).end(body));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${portOf(server)}`;
  dir = mkdtempSync(join(tmpdir(), 'qadaddy-accept-'));
});

beforeEach(() => {
  accepts = [];
  rmSync(join(dir, RAN), { force: true });
});

after(() => {
  rmSync(dir, { recursive: true, force: true });
  server.close();
  server.closeAllConnections();
});

const scriptOf = (language: keyof typeof GENERATORS, entries: Entry[]): string => {
  const { steps, activeLinks } = chainOf(recordingOf(entries));
  return GENERATORS[language](steps, activeLinks);
};

/** Starts a script in `dir`, so that a command that got out of its quotes leaves its file there. */
async function start(program: string, script: string): Promise<Ran> {
  const file = join(dir, `${randomUUID()}.mts`); // bash does not look at the name
  writeFileSync(file, script);
  const env = { PATH: process.env.PATH, BASE_URL: base, PASSWORD: 'a' };
  const ended: unknown = await promisify(execFile)(program, [file], { cwd: dir, env }).then((output) => ({ ...output, code: 0 }), (error: unknown) => error);
  const isPassed = get(ended, 'code') === 0 && text(get(ended, 'stdout'), 'its output').includes('"hi"');
  return { isPassed, said: text(get(ended, 'stderr'), 'its errors'), accepts };
}

async function playTest(script: string): Promise<Ran> {
  const { sent, error } = await play(script, {
    env: { PASSWORD: 'a' },
    reply: ({ method, url, headers }) => {
      const { status, body } = siteAnswer(method, new URL(url).pathname, headers.Accept);
      return answer(status, body);
    },
  });
  return { isPassed: error === null, said: error === null ? '' : messageOf(error), accepts: sent.map(({ headers }) => headers.Accept) };
}

/** The refusal test, on a site that sends a call without sign-in on to the sign-in page when it does not ask for JSON. */
async function playRefusals(entries: Entry[]): Promise<Ran> {
  const { sent, problems } = await runNotes(
    entries,
    (call, kind) => (asksForJson(call.headers.Accept) ? REFUSE(call, kind) : { status: 302, location: '/login' }),
    { real: ({ headers }) => (asksForJson(headers.Accept) ? undefined : { status: 200, body: PAGE }) },
  );
  return { isPassed: problems.length === 0, said: problems.join('\n'), accepts: sent.map(({ headers }) => headers.Accept) };
}

const missingTools = ['bash', 'curl', 'jq'].filter((tool) => spawnSync(tool, ['--version']).error !== undefined);

/** `sha256` is the hash of the text for CHAIN without an Accept header, made by the code from before a script sent one. */
interface Kind { textOf: (entries: Entry[]) => string; run: (entries: Entry[]) => Promise<Ran>; sha256: string; skip: string | false }
const KINDS: Record<string, Kind> = {
  bash: {
    textOf: (entries) => scriptOf('bash', entries),
    run: (entries) => start('bash', scriptOf('bash', entries)),
    sha256: '62732a1bcc92f80671446745404fe607b98e85ff6d1e84887b65d234cb4d9bc5',
    skip: missingTools.length > 0 ? `needs ${missingTools.join(', ')}` : false,
  },
  TypeScript: {
    textOf: (entries) => scriptOf('typescript', entries),
    run: (entries) => start(process.execPath, scriptOf('typescript', entries)),
    sha256: '637ad1c9e2f318c3ade65fba19ad61806c4e7f2078c35a62438619332ff58f8b',
    skip: false,
  },
  Playwright: {
    textOf: (entries) => scriptOf('playwright', entries),
    run: (entries) => playTest(scriptOf('playwright', entries)),
    sha256: '23433c587ba5169581c69cfb9bfdb2a884f471051cc3593e888bcde5a979b346',
    skip: false,
  },
  refusal: {
    textOf: (entries) => refusalTest(recordingOf(entries)).text,
    run: playRefusals,
    sha256: '35fbdf88a9ca3084fcce2ee6deae929190aa3f25fc512e4b8a38f742895f2259',
    skip: false,
  },
};

// ---------- values that could get out of a string, and values that the scripts cannot send alike ----------

const SENT: Record<string, string> = {
  'a single quote': `application/json;a=';touch ${RAN};'`,
  'a double quote': `application/json;a=";touch ${RAN};"`,
  'a backtick': `application/json;a=\`touch ${RAN}\``,
  'a command in $()': `application/json;a=$(touch ${RAN})`,
  'a template expression': 'application/json;a=${process.exit(7)}',
  'a backslash': `application/json;a=\\';touch ${RAN};\\";\\`,
  'the end of a comment': `application/json;a=*/touch ${RAN}//`,
};
const LEFT_OUT: Record<string, string> = {
  'a line end': `application/json\ntouch ${RAN}\n`,
  'a line end and a header of its own': 'application/json\r\nX-Role: admin',
  'U+2028': `application/json\u2028touch ${RAN}//\u2028`,
  'U+2029': `application/json\u2029touch ${RAN}//\u2029`,
  'a letter that is not ASCII': 'application/json;a=é',
  'no text': '',
  'only a space': ' ',
};

for (const [kind, { textOf, run, sha256, skip }] of Object.entries(KINDS)) {
  test(`${kind}: each call sends its recorded Accept, so the script passes on a site that answers JSON only when asked for it`, { skip }, async () => {
    const { isPassed, said, accepts: sent } = await run(withAccept(CHAIN, JSON_FIRST));

    assert.ok(isPassed, said);
    assert.ok(sent.length >= CHAIN.length);
    assert.deepEqual([...new Set(sent)], [JSON_FIRST]);
  });

  test(`${kind}: each call sends its own Accept, and not that of another call`, { skip }, async () => {
    const values = [JSON_FIRST, 'application/json;v=2', 'application/json;v=3'];
    const entries = CHAIN.flatMap((entry, index) => withAccept([entry], itemAt(values, index)));

    const { isPassed, said, accepts: sent } = await run(entries);

    assert.ok(isPassed, said);
    assert.deepEqual([...new Set(sent)].toSorted(), values.toSorted());
  });

  test(`${kind}: without a recorded Accept, and with "*/*", the text is byte for byte the one from before a script sent the header`, () => {
    const texts = [undefined, '*/*', ' */* '].map((value) => textOf(withAccept(CHAIN, value)));

    assert.deepEqual(texts.map((script) => createHash('sha256').update(script).digest('hex')), [sha256, sha256, sha256]);
  });

  for (const [what, value] of Object.entries(SENT)) {
    test(`${kind}: an Accept with ${what} is sent as it was recorded, and runs nothing`, { skip }, async () => {
      const { isPassed, said, accepts: sent } = await run(withAccept(CHAIN, value));

      assert.ok(isPassed, said);
      assert.deepEqual([...new Set(sent)], [value]);
      assert.equal(existsSync(join(dir, RAN)), false);
    });
  }

  for (const [what, value] of Object.entries(LEFT_OUT)) {
    test(`${kind}: an Accept with ${what} is left out, so the script is the one without it`, () => {
      assert.equal(textOf(withAccept(CHAIN, value)), textOf(CHAIN));
    });
  }
}

// The hashes are from the code before a script sent the header. Those of its refusal and its browser test are in baseline.json.
test('a file that an older QADaddy saved, with "*/*" or no Accept in each call, gives the scripts that it gave then', () => {
  const { steps, activeLinks } = chainOf(fromHar(readFileSync(new URL('./saved/share-with-clicks.har.json', import.meta.url), 'utf8')));

  const hashes = Object.fromEntries(Object.entries(GENERATORS).map(([language, generate]) => [language, createHash('sha256').update(generate(steps, activeLinks)).digest('hex')]));

  assert.deepEqual(hashes, {
    typescript: '8b616507af4e76a15126e9ad7ff6cdd8761221b6d56bcd885d7af602ea26a36f',
    bash: 'a994b936f6d855441f91939bb8de1f595d33994b0715ac9fe6237aa913821c6c',
    playwright: 'a6ee629ca3dd0c8aad7dff46c1468bb99243725488260387c8066a461704d4d9',
  });
});

test('an Accept that was recorded in small letters, as HTTP/2 has it, is sent too', () => {
  const script = scriptOf('bash', withAccept([READ], 'application/json', 'accept'));

  assert.ok(script.includes("-H 'accept: application/json'"), script);
});

test('the browser test is the same with and without a recorded Accept: there the page sends it', () => {
  const visit = (entries: Entry[]): Recording => ({ ...recordingOf(entries), actions: [{ kind: 'open', page: `${API}/`, at: '2026-12-14T18:00:00.000Z' }] });

  assert.equal(browserTest(visit(withAccept(CHAIN, JSON_FIRST))).text, browserTest(visit(CHAIN)).text);
});

test('the panel counts Accept among the headers that a script sends as recorded', () => {
  assert.deepEqual(['Accept', 'accept', 'Accept-Language'].map(isHardCodedHeader), [true, true, false]);
});

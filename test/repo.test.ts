// The rules for the files of this repository: TypeScript only, no file over 800 lines, no way around the type check, and no
// Node API in the code that runs in Chrome. New files count before they are committed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const MAX_LINES = 800;

const inFolder = (folder: string, extension: string, names: string): string[] => names.trim().split(/\s+/).map((name) => `${folder}/${name}${extension}`);

// The JavaScript that the port has not reached yet. This list only gets shorter: a file leaves it when it becomes TypeScript.
const NOT_PORTED_YET = [
  ...inFolder('cli', '.js', 'qadaddy test/cli.test'),
  ...inFolder('extension', '.js', 'devtools panel'),
  ...inFolder('extension/lib', '.js', `
    actions browser-test calls codegen correlate fields har playwright recorder recording records redact refusal-test refusals timers`),
  ...inFolder('extension/test', '.js', 'helpers mini-site stand-in'),
  ...inFolder('extension/test', '.test.js', `
    actions browser-test codegen cookies.e2e cookies correlate demo-action demo-api-key demo-csrf demo-share demo-signin expiry fields form
    headers left-out name playwright real-site.e2e real-site recording redact.e2e redact refusals run.e2e script-hashes`),
  ...inFolder('demo/tests', '.mjs', 'clicks-page panel-page proxy record-fixture site'),
  ...inFolder('demo/tests', '.spec.mjs', 'actions api browser cli-browser cli clicks locators panel playwright presses refusals replay rotation'),
];

// Files that are split later: the first when the tests are improved (step 8 of the port), the second when demo/ is ported (step 9).
const TOO_LONG_YET = ['extension/test/refusals.test.js', 'demo/tests/browser.spec.mjs'];

const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8' })
  .split('\n').filter((file) => file !== '' && existsSync(join(ROOT, file)));
const read = (file: string): string => readFileSync(join(ROOT, file), 'utf8');

// ---------- TypeScript only ----------

test('no JavaScript file is in the repository but the ones that are not ported yet', () => {
  const javaScript = files.filter((file) => /\.[cm]?jsx?$/.test(file));

  const added = javaScript.filter((file) => !NOT_PORTED_YET.includes(file));

  assert.deepEqual(added, [], 'new code is TypeScript');
});

test('each file on the list of JavaScript that is not ported yet exists', () => {
  const gone = NOT_PORTED_YET.filter((file) => !files.includes(file));

  assert.deepEqual(gone, [], 'take it off the list');
});

// ---------- short files ----------

const linesOf = (file: string): number => read(file).split('\n').length - 1;

test(`no source or test file has more than ${MAX_LINES} lines`, () => {
  const tooLong = files.filter((file) => /\.[cm]?[jt]sx?$/.test(file) && linesOf(file) > MAX_LINES);

  assert.deepEqual(tooLong.toSorted(), TOO_LONG_YET.toSorted());
});

// ---------- no way around the type check ----------

/** The ways around the type check in a TypeScript source, as "line: what". Text in a string is no code, so a generated script may say `any`. */
function waysAround(source: string): string[] {
  const file = ts.createSourceFile('source.ts', source, ts.ScriptTarget.Latest, true);
  const at = (position: number): number => file.getLineAndCharacterOfPosition(position).line + 1;
  const nameOf = (node: ts.Node): string | undefined => {
    if (node.kind === ts.SyntaxKind.AnyKeyword) return 'any';
    if (ts.isAsExpression(node) && !ts.isConstTypeReference(node.type)) return 'as';
    if (ts.isTypeAssertionExpression(node)) return 'as';
    return ts.isNonNullExpression(node) ? '!' : undefined;
  };
  const inCode = (node: ts.Node): string[] => {
    const name = nameOf(node);
    const below: string[] = [];
    ts.forEachChild(node, (child) => { below.push(...inCode(child)); });
    return [...(name === undefined ? [] : [`${at(node.getStart(file))}: ${name}`]), ...below];
  };
  const inComments = [...source.matchAll(/\/[/*]+\s*@(ts-(?:ignore|expect-error|nocheck))/g)].map(({ index, 1: name }) => `${at(index)}: @${name}`);
  return [...inCode(file), ...inComments];
}

const EXAMPLES: [source: string, found: string[]][] = [
  ['const a: any = 1;', ['1: any']],
  ['const a: Record<string, any[]> = {};', ['1: any']],
  ['\nconst a = b as string;', ['2: as']],
  ['const a = b as unknown as string;', ['1: as', '1: as']],
  ['const a = <string>b;', ['1: as']],
  ['const a = b!.c;', ['1: !']],
  ['// @ts' + '-ignore\nconst a = 1;', ['1: @ts-ignore']],
  ['/* @ts' + '-expect-error */ const a = 1;', ['1: @ts-expect-error']],
  ['// @ts' + '-nocheck', ['1: @ts-nocheck']],
  ["const a = ['x'] as const;", []],
  ["const script = 'const a: any = b as string;'; // any, as", []],
  ["import { a as b } from './a.ts';", []],
];
for (const [source, found] of EXAMPLES) {
  test(`the check for ways around the types finds ${found.length === 0 ? 'nothing' : found.join(' and ')} in ${JSON.stringify(source)}`, () => {
    assert.deepEqual(waysAround(source), found);
  });
}

test('no TypeScript source has any, a cast, a "!" for "not null" or a comment that turns the type check off', () => {
  const isOurs = (file: string): boolean => /\.[cm]?tsx?$/.test(file) && (!file.startsWith('demo/') || file.startsWith('demo/tests/'));

  const found = files.filter(isOurs).flatMap((file) => waysAround(read(file)).map((way) => `${file}:${way}`));

  assert.deepEqual(found, []);
});

// ---------- browser code ----------

// `npm run typecheck` sees this in TypeScript files only. This covers the JavaScript that is left: go over it with the settings
// for browser code, and look only for names and modules that do not exist there. When no JavaScript is left, this test can go.
test('the code of the extension uses no name that Chrome does not have, such as Buffer or process', () => {
  const tsc = join(ROOT, 'node_modules/typescript/bin/tsc');

  const { stdout, stderr } = spawnSync(process.execPath, [tsc, '-p', 'tsconfig.browser.json', '--checkJs', '--pretty', 'false'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1e8 });

  assert.match(stdout, /^extension\/.*: error TS7006: /m, `the JavaScript was not checked: ${stdout.slice(0, 500)}${stderr}`);
  assert.deepEqual(stdout.split('\n').filter((line) => /Cannot find (name|module|namespace)/.test(line)), []);
});

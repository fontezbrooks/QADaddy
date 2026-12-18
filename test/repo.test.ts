// The rules for the files of this repository: TypeScript only, no file over 800 lines and no way around the type check. New
// files count before they are committed. That the code that runs in Chrome uses no Node API, `npm run typecheck` checks.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import ts from "typescript";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const MAX_LINES = 800;

const files = execFileSync(
  "git",
  ["ls-files", "--cached", "--others", "--exclude-standard"],
  { cwd: ROOT, encoding: "utf-8" }
)
  .split("\n")
  .filter((file) => file !== "" && existsSync(path.join(ROOT, file)));
const read = (file: string): string =>
  readFileSync(path.join(ROOT, file), "utf-8");

// ---------- TypeScript only ----------

test("no JavaScript file is in the repository: new code is TypeScript", () => {
  const javaScript = files.filter((file) => /\.[cm]?jsx?$/u.test(file));

  assert.deepEqual(
    javaScript,
    [],
    `new code is TypeScript, and these files are not: ${javaScript.join(", ")}`
  );
});

// ---------- short files ----------

const linesOf = (file: string): number => read(file).split("\n").length - 1;

test(`no source or test file has more than ${MAX_LINES} lines`, () => {
  const tooLong = files.filter(
    (file) => /\.[cm]?[jt]sx?$/u.test(file) && linesOf(file) > MAX_LINES
  );

  assert.deepEqual(tooLong, [], `split these files: ${tooLong.join(", ")}`);
});

// ---------- no way around the type check ----------

/** The ways around the type check in a TypeScript source, as "line: what". Text in a string is no code, so a generated script may say `any`. */
const waysAround = (source: string): string[] => {
  const file = ts.createSourceFile(
    "source.ts",
    source,
    ts.ScriptTarget.Latest,
    true
  );
  const at = (position: number): number =>
    file.getLineAndCharacterOfPosition(position).line + 1;
  const nameOf = (node: ts.Node): string | undefined => {
    if (node.kind === ts.SyntaxKind.AnyKeyword) {
      return "any";
    }
    if (ts.isAsExpression(node) && !ts.isConstTypeReference(node.type)) {
      return "as";
    }
    if (ts.isTypeAssertionExpression(node)) {
      return "as";
    }
    return ts.isNonNullExpression(node) ? "!" : undefined;
  };
  const inCode = (node: ts.Node): string[] => {
    const name = nameOf(node);
    const below: string[] = [];
    ts.forEachChild(node, (child) => {
      below.push(...inCode(child));
    });
    return [
      ...(name === undefined ? [] : [`${at(node.getStart(file))}: ${name}`]),
      ...below,
    ];
  };
  const inComments = [
    ...source.matchAll(
      /\/[/*]+\s*@(?<name>ts-(?:ignore|expect-error|nocheck))/gu
    ),
  ].map(({ index, 1: name }) => `${at(index)}: @${name}`);
  return [...inCode(file), ...inComments];
};

// In one piece these comments would turn the check off in this file too.
const TS = "@ts";
const EXAMPLES: [source: string, found: string[]][] = [
  ["const a: any = 1;", ["1: any"]],
  ["const a: Record<string, any[]> = {};", ["1: any"]],
  ["\nconst a = b as string;", ["2: as"]],
  ["const a = b as unknown as string;", ["1: as", "1: as"]],
  ["const a = <string>b;", ["1: as"]],
  ["const a = b!.c;", ["1: !"]],
  [`// ${TS}-ignore\nconst a = 1;`, ["1: @ts-ignore"]],
  [`/* ${TS}-expect-error */ const a = 1;`, ["1: @ts-expect-error"]],
  [`// ${TS}-nocheck`, ["1: @ts-nocheck"]],
  ["const a = ['x'] as const;", []],
  ["const script = 'const a: any = b as string;'; // any, as", []],
  ["import { a as b } from './a.ts';", []],
];
for (const [source, found] of EXAMPLES) {
  test(`the check for ways around the types finds ${found.length === 0 ? "nothing" : found.join(" and ")} in ${JSON.stringify(source)}`, () => {
    assert.deepEqual(waysAround(source), found);
  });
}

test('no TypeScript source has any, a cast, a "!" for "not null" or a comment that turns the type check off', () => {
  const isOurs = (file: string): boolean =>
    /\.[cm]?tsx?$/u.test(file) &&
    (!file.startsWith("demo/") || file.startsWith("demo/tests/"));

  const found = files
    .filter(isOurs)
    .flatMap((file) => waysAround(read(file)).map((way) => `${file}:${way}`));

  assert.deepEqual(found, []);
});

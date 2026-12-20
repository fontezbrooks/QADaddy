// Pure: how a browser test looks for accessibility problems, when it is asked to: where a page is scanned, what it is called, and the helper
// that scans it. axe does the work, and the person installs it. A problem is red only when the file beside the recording does not have it.

import { isIdLike, safeDecode } from "./correlate.ts";
import { originOf } from "./har.ts";
import { pageEnds, untilLoaded, watchLoading } from "./page-ends.ts";
import type { Action } from "./types.ts";

/** How many seconds a scan may take: the page comes to rest, and then axe looks at it. */
const SCAN_S = 40;
const MAX_NAME = 200;

/** What a test with scans is told. `known` is the file with the known problems as the test sees it. Without it the file lies beside the test. */
export interface Accessibility {
  known?: string;
}
/** What scans add to the text of a test. */
export interface ScanParts {
  note: string;
  imports: string[];
  processType: string;
  seconds: number;
  begin: string[];
  /** The lines in front of the action at `index`, and behind the last one when that is their number. */
  linesAt: (index: number) => string[];
  helpers: string[];
}

const withoutIds = (path: string): string =>
  path
    .split("/")
    .map((part) => (isIdLike(safeDecode(part)) ? "*" : part))
    .join("/");
/** What a page is called: its recorded path without ids, and for a page of another site than the first one that site in front. */
const nameOf = (page: string, first: string): string => {
  const { host, pathname, hash } = new URL(page);
  const route = /^#!?\/[^?]*/u.exec(hash)?.[0] ?? "";
  const site = originOf(page) === originOf(first) ? "" : host;
  return `${site}${withoutIds(pathname)}${withoutIds(route)}`
    .replaceAll(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, " ")
    .slice(0, MAX_NAME);
};

const NOTE =
  "It looks for accessibility problems with axe (npm install -D @axe-core/playwright). axe finds only a part of them: a test that passes does not mean that the site is accessible.";
const AXE_IMPORT = "import { AxeBuilder } from '@axe-core/playwright';";
const PROCESS =
  "declare const process: { env: Record<string, string | undefined> };";
// Not `import`: a project without the types of Node would show an error for it.
const PROCESS_TYPE =
  "declare const process: { env: Record<string, string | undefined>; getBuiltinModule: (name: string) => any };";

// The elements of HTML, and the two for what is drawn or calculated in it. A page can have others, and gives them any name.
const HTML_TAGS =
  "a abbr address area article aside audio b bdi bdo blockquote body br button canvas caption center cite code col colgroup data datalist dd del details dfn dialog div dl dt em embed fieldset figcaption figure font footer form frame frameset h1 h2 h3 h4 h5 h6 head header hgroup hr html i iframe img input ins kbd label legend li link main map mark marquee math menu meta meter nav object ol optgroup option output p param picture pre progress q s samp script search section select slot small source span strong style sub summary sup svg table tbody td template textarea tfoot th thead time title tr track u ul var video".split(
    " "
  );
const TAGS_IN_LINE = 24;
const tagLines = HTML_TAGS.flatMap((_, at) =>
  at % TAGS_IN_LINE === 0
    ? [`  '${HTML_TAGS.slice(at, at + TAGS_IN_LINE).join(" ")}',`]
    : []
);

const WAIT = "Repair them. When you know them and they have to wait,";
/** What the red test says about a problem that has to wait: the option of the command that made it, or the variable when a person runs it. */
const howToAccept = (isFromCommand: boolean): string =>
  isFromCommand
    ? `${WAIT} run the same command once with --accept-problems.`
    : `${WAIT} run the test once with QADADDY_ACCEPT_PROBLEMS=1.`;

const SCAN = [
  "// What axe found comes out of the page, and the page can change it. So no text of it is shown or kept: the words of a rule come from axe here",
  '// in the test, and a place is made of the HTML tags below. Any other tag is "*".',
  "const LEVELS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'];",
  "const TAGS = new Set([",
  ...tagLines,
  "].join(' ').split(' '));",
  "const isAccepting = process.env.QADADDY_ACCEPT_PROBLEMS === '1';",
  "",
  '// `count` is how many places have this name. In the file a person can write "any" in its place.',
  "type Problem = { page: string; rule: string; place: string; count: number | 'any' };",
  "type Part = { tag: string; at: string };",
  "type Found = Problem & { count: number; paths: Part[][][] };",
  "type Problems = { page: Page; loading: Set<Request>; changedAt: number; file: string; rules: Map<string, { help: string; link: string }>; known: Map<string, Problem>; found: Map<string, number>; unsure: Map<string, number>; isWhole: boolean };",
  "const keyOf = ({ page, rule, place }: Problem): string => JSON.stringify([page, rule, place]);",
  "const plain = (text: unknown): string => String(text).replace(/[\\p{Cc}\\p{Cf}\\u2028\\u2029]+/gu, ' ').slice(0, 200);",
  "",
  "const isProblem = ({ page, rule, place, count }: Record<string, unknown>): boolean =>",
  "  [page, rule, place].every((text) => typeof text === 'string') && (count === 'any' || (Number.isInteger(count) && Number(count) > 0));",
  "",
  "// `known` is the file with the known problems, seen from this test. Without it the file lies beside the test.",
  "function watchProblems(page: Page, known?: string): Problems {",
  "  const [fs, path, { createRequire }] = ['node:fs', 'node:path', 'node:module'].map((name) => process.getBuiltinModule(name));",
  "  const own = test.info().file;",
  `  const file = known === undefined ? \`\${own}-accessibility.json\` : path.resolve(path.dirname(own), known);`,
  "  const axe = createRequire(createRequire(own).resolve('@axe-core/playwright'))('axe-core');",
  "  const rules = axe.getRules(LEVELS).map(({ ruleId, help, helpUrl }: Record<string, string>) => [ruleId, { help, link: helpUrl?.split('?')[0] }]);",
  "  const problems: Problems = { page, loading: new Set(), changedAt: Date.now(), file, rules: new Map(rules), known: new Map(), found: new Map(), unsure: new Map(), isWhole: true };",
  "  if (fs.existsSync(file)) {",
  "    const text = fs.readFileSync(file, 'utf-8').replace(/^\\uFEFF/, '');",
  "    try {",
  "      const { problems: listed } = JSON.parse(text);",
  "      if (!Array.isArray(listed) || !listed.every(isProblem)) throw new Error('no list');",
  "      for (const problem of listed) problems.known.set(keyOf(problem), problem);",
  "    } catch {",
  `      throw new Error(\`\${plain(path.relative('', file))} is not a list of known problems. Repair it, or remove it and accept the problems again.\`);`,
  "    }",
  "  }",
  ...watchLoading("problems"),
  "  return problems;",
  "}",
  "",
  "// Looks for problems on the page as it is now. One that is not known makes the test red, but does not stop it, so that one run shows them all.",
  "// A frame of another site is left out: its problems are not those of this site, and it can change at any time.",
  "async function scan(problems: Problems, name: string): Promise<void> {",
  "  const { page, loading, rules, known, found, unsure } = problems;",
  "  const end = Date.now() + 30_000;",
  "  let result: { sure: Found[]; unsure: Found[] } | null = null;",
  "  // The page can move on while axe looks at it.",
  "  for (let tries = 0; result === null && tries < 3 && Date.now() < end; tries++) {",
  ...untilLoaded("problems").map((line) => `  ${line}`),
  "    const options = { runOnly: { type: 'tag' as const, values: LEVELS }, resultTypes: ['violations' as const, 'incomplete' as const], ancestry: true, preload: false };",
  "    const scanned = inTime(new AxeBuilder({ page }).options(options).setLegacyMode().analyze(), end - Date.now());",
  "    result = await scanned.then(({ violations, incomplete }) => ({ sure: problemsIn(violations, name, rules), unsure: problemsIn(incomplete, name, rules) })).catch(() => null);",
  "  }",
  "  if (result === null) {",
  "    problems.isWhole = false;",
  `    expect.soft(result, \`axe could not check the page \${name} for accessibility problems.\`).not.toBeNull();`,
  "    return;",
  "  }",
  "  const limitOf = (problem: Found) => {",
  "    const { count = 0 } = known.get(keyOf(problem)) ?? {};",
  "    return count === 'any' ? Infinity : count;",
  "  };",
  "  const fresh = result.sure.filter((problem) => problem.count > Math.max(limitOf(problem), found.get(keyOf(problem)) ?? 0));",
  "  for (const problem of result.sure) found.set(keyOf(problem), Math.max(problem.count, found.get(keyOf(problem)) ?? 0));",
  "  for (const problem of result.unsure) unsure.set(keyOf(problem), Math.max(problem.count, unsure.get(keyOf(problem)) ?? 0));",
  "  if (fresh.length === 0 || isAccepting) return;",
  "  const lines = fresh.slice(0, 20).flatMap((problem) => {",
  "    const { rule, place, count, paths } = problem;",
  `    const alike = count === 1 ? '' : \` (\${count} like this one, \${limitOf(problem)} known)\`;`,
  `    const shown = paths.slice(0, 5).map((path) => \`    \${selectorOf(path)}\`);`,
  `    return ['', \`\${rule}: \${rules.get(rule)?.help}\`, \`  \${rules.get(rule)?.link}\`, \`  \${place}\${alike}\`, ...shown, ...(paths.length > 5 ? [\`    and \${paths.length - 5} more\`] : [])];`,
  "  });",
  `  const more = fresh.length > 20 ? ['', \`and \${fresh.length - 20} more problems\`] : [];`,
  `  expect.soft(fresh.length, [\`New accessibility problems on the page \${name}:\`, ...lines, ...more, '', HOW_TO_ACCEPT].join('\\n')).toBe(0);`,
  "}",
  "",
  "async function inTime<T>(work: Promise<T>, ms: number): Promise<T> {",
  "  let timer: ReturnType<typeof setTimeout> | undefined;",
  "  const late = new Promise<never>((_, refuse) => { timer = setTimeout(() => refuse(new Error('too late')), ms); });",
  "  return Promise.race([work, late]).finally(() => clearTimeout(timer));",
  "}",
  "",
  "// The problems of a page by rule and place. Throws when it is not what axe gives.",
  "function problemsIn(violations: any, page: string, rules: Problems['rules']): Found[] {",
  "  const all = new Map<string, Found>();",
  "  for (const { id, nodes } of violations) {",
  "    if (!rules.has(id)) throw new Error('no rule of axe');",
  "    for (const { ancestry } of nodes) {",
  "      const path = partsOf(ancestry);",
  "      const problem: Found = { page, rule: id, place: placeOf(path), count: 0, paths: [] };",
  "      const same = all.get(keyOf(problem)) ?? problem;",
  "      same.paths.push(path);",
  "      all.set(keyOf(problem), same);",
  "    }",
  "  }",
  "  return [...all.values()].map((problem) => ({ ...problem, count: countOf(problem.paths.map((path) => path.flat())) }));",
  "}",
  "",
  '// The way to an element, as axe gives it: "html > body > ul:nth-child(2) > li", with a text more for each frame and each shadow root.',
  "function partsOf(ancestry: unknown): Part[][] {",
  "  return [ancestry].flat(3).map((path) => String(path).split(' > ').slice(-100).map((part) => {",
  "    const [, tag = '', at = ''] = /^(.*?)(:nth-child\\(\\d{1,6}\\))?$/.exec(part) ?? [];",
  "    return { tag: TAGS.has(tag) ? tag : '*', at };",
  "  }));",
  "}",
  "const selectorOf = (path: Part[][]): string => path.map((parts) => parts.filter(({ tag }, at) => tag !== 'html' || parts.length === at + 1).map(({ tag, at }) => tag + at).join(' > ')).join(' >> ');",
  "",
  "// The name of a place: its tags without numbers, because another run can have more elements in front of it, and without the boxes around it.",
  "function placeOf(path: Part[][]): string {",
  "  const last = path.at(-1)?.at(-1);",
  "  const names = path.map((parts) => parts.filter((part) => part === last || !/^(?:html|body|div|span)$/.test(part.tag)).map(({ tag }) => tag).slice(-12).join(' '));",
  "  return names.filter(Boolean).slice(-6).join(' >> ');",
  "}",
  "",
  "// How many places these are. The rows of a list or a table are alike and another run can have more of them, so only the row with the most counts.",
  "function countOf(paths: Part[][]): number {",
  "  const inside = new Map<string, Part[][]>();",
  "  for (const [part, ...rest] of paths) {",
  "    if (part === undefined) continue;",
  "    const key = part.tag + part.at;",
  "    inside.set(key, inside.get(key) ?? []);",
  "    inside.get(key)?.push(rest);",
  "  }",
  "  let rows = 0;",
  "  let others = paths.filter((path) => path.length === 0).length;",
  "  for (const [key, rest] of inside) {",
  "    if (/^(?:li|tr|article|option|dt|dd)(?::|$)/.test(key)) rows = Math.max(rows, countOf(rest)); else others += countOf(rest);",
  "  }",
  "  return rows + others;",
  "}",
  "",
  "// Says at the end which known problems are gone, or writes the file when the person asks for it.",
  "function tellProblems({ file, rules, known, found, unsure, isWhole }: Problems): void {",
  "  const [fs, path] = ['node:fs', 'node:path'].map((name) => process.getBuiltinModule(name));",
  "  const shown = plain(path.relative('', file));",
  "  const places = [...unsure.values()].reduce((sum, count) => sum + count, 0);",
  `  if (places > 0) console.log(\`Accessibility: axe is not sure about \${places} place\${places === 1 ? '' : 's'}. A person has to look there.\`);`,
  "  if (!isWhole) return; // what was not looked at is not gone",
  "  if (isAccepting) {",
  "    const all = [...found.keys()].sort().map((key) => {",
  "      const [page = '', rule = '', place = ''] = JSON.parse(key) as string[];",
  "      return { page, rule, ...rules.get(rule), place, count: known.get(key)?.count === 'any' ? 'any' : found.get(key) };",
  "    });",
  "    const about = 'Accessibility problems that are known, so they do not make the test fail. Take out what is repaired.';",
  "    // 'wx' does not follow a link that leads to a new file.",
  `    fs.writeFileSync(file, \`\${JSON.stringify({ about, problems: all }, null, 2)}\\n\`, { flag: fs.existsSync(file) ? 'w' : 'wx' });`,
  `    console.log(\`Accessibility: \${all.length} known problem\${all.length === 1 ? ' is' : 's are'} in \${shown} now.\`);`,
  "    return;",
  "  }",
  "  const gone = [...known].filter(([key, { count }]) => !found.has(key) || Number(count) > Number(found.get(key)));",
  "  if (gone.length === 0) return;",
  `  console.log(\`Accessibility: \${gone.length} known problem\${gone.length === 1 ? ' is' : 's are'} gone. Take \${gone.length === 1 ? 'it' : 'them'} out of \${shown}, or accept the problems again:\`);`,
  `  for (const [key, { page, rule, place, count }] of gone) console.log(\`  \${plain(page)}  \${plain(rule)}  \${plain(place)}  (\${found.get(key) ?? 0} of \${plain(count)} left)\`);`,
  "}",
  "",
];

/** What a test has without scans. */
const NO_SCANS: ScanParts = {
  note: "",
  imports: [],
  processType: PROCESS,
  seconds: 0,
  begin: [],
  linesAt: () => [],
  helpers: [],
};

/**
 * What the scans add to a test: one at each end of a page, see page-ends.ts. `isFromCommand` is true when `qadaddy run` writes the test.
 */
export const scanParts = (
  accessibility: Accessibility | undefined,
  actions: Action[],
  leads: Set<number>,
  isFromCommand: boolean
): ScanParts => {
  if (accessibility === undefined) {
    return NO_SCANS;
  }
  const { known } = accessibility;
  const ends = pageEnds(actions, leads);
  return {
    note: NOTE,
    imports: [AXE_IMPORT],
    processType: PROCESS_TYPE,
    seconds: SCAN_S * ends.length,
    begin: [
      `  const problems = watchProblems(page${known === undefined ? "" : `, ${JSON.stringify(known)}`});`,
    ],
    linesAt: (index) => [
      ...ends
        .filter(({ before }) => before === index)
        .flatMap(({ page }) => [
          "",
          `  await scan(problems, ${JSON.stringify(nameOf(page, actions[0]?.page ?? page))});`,
        ]),
      ...(index === actions.length ? ["  tellProblems(problems);"] : []),
    ],
    helpers: [
      `const HOW_TO_ACCEPT = ${JSON.stringify(howToAccept(isFromCommand))};`,
      ...SCAN,
    ],
  };
};

// Pure: the helpers that a browser test brings with it, as lines of TypeScript. browser-test.ts takes the ones that a test needs.

import { PICTURES } from "./browser-pictures.ts";
import { ASKS_FOR, IS_CALL } from "./calls.ts";
import { NEW_ID, RECORD_ID, SHOW_ROW } from "./records.ts";

const FILL_SECRET = [
  "// The HTML report of Playwright shows what fill() typed, and so does its error. So a secret is typed another way.",
  "async function fillSecret(field: Locator, secret: string): Promise<void> {",
  "  await field.fill(''); // waits until the field takes text, and puts the cursor in it",
  "  const isTyped = await field.evaluate((element, text) => element.ownerDocument.execCommand('insertText', false, text), secret);",
  "  if (!isTyped) throw new Error('The field did not take the text.');",
  "  secretFields.push(await field.elementHandle());",
  "}",
  "",
  "// After a failure Playwright writes down what the page shows, with what is in its fields.",
  "const secretFields: (ElementHandle | null)[] = [];",
  "test.afterEach(async () => {",
  "  for (const field of secretFields.splice(0)) {",
  "    await field?.evaluate((element) => { (element as HTMLInputElement).value = ''; }).catch(() => {}); // the page has moved on",
  "  }",
  "});",
  "",
];

// Not expect.poll(): its report has an entry for each try, and now and then one of them hides which step failed.
const WAIT_UNTIL = [
  "async function waitUntil(isSo: () => boolean | Promise<boolean>, message: string, timeout: number): Promise<void> {",
  "  for (const end = Date.now() + timeout; !(await isSo()); await new Promise((done) => setTimeout(done, 50))) {",
  "    if (Date.now() > end) throw new Error(message);",
  "  }",
  "}",
  "",
];

export const ANSWERS_TO = [
  "// The calls of the page, in the order they were sent. `opened` is the place in `sent` where the open page begins, and `begun`",
  "// where the last step that waits began. `fresh` is the time the last write was answered.",
  "type Calls = { page: Page; sent: Request[]; answers: Map<Request, Response>; done: Set<Request>; failed: Set<Request>; guessed: Set<Response>; opened: number; openedAt: number; begun: number; fresh: number };",
  "",
  "function watchCalls(page: Page): Calls {",
  "  const calls: Calls = { page, sent: [], answers: new Map(), done: new Set(), failed: new Set(), guessed: new Set(), opened: 0, openedAt: Date.now(), begun: 0, fresh: 0 };",
  "  page.on('request', (request) => { if (['fetch', 'xhr'].includes(request.resourceType())) calls.sent.push(request); });",
  "  page.on('response', (response) => { calls.answers.set(response.request(), response); });",
  "  page.on('requestfailed', (request) => { if (!calls.answers.has(request)) calls.failed.add(request); });",
  "  return calls;",
  "}",
  "",
  "function newPage(calls: Calls, opened = calls.sent.length): void {",
  "  calls.opened = opened;",
  "  calls.openedAt = Date.now();",
  "}",
  "",
  "// By the clock of the browser. Playwright can report an answer after the call that followed on it.",
  "const answeredAt = (request: Request): number => request.timing().startTime + Math.max(request.timing().responseStart, 0) - 5; // the times differ a little",
  "",
  '// A call is "POST https://example.com/api/rooms", and for GraphQL the operation too. A "*" is an id that is not known yet.',
  "// nth: which one since the page was opened. isNeeded: a later address takes an id from the answer. isFresh: sent after the",
  "// writes of the steps before. after: sent after the answer to that one of the same list. seconds: it took long in the recording.",
  "// isRead: a GraphQL query, which changes nothing. like: what tells it from the other calls of its name, which are in unlike.",
  "// beside: how many of those the same step sent.",
  "type Wanted = string | { call: string; nth?: number; isNeeded?: true; isFresh?: true; after?: number; seconds?: number; isRead?: true; beside?: number; like?: Record<string, string>; unlike?: Record<string, string>[] };",
  "",
  "// Does `act` and returns the answer to each call in `wanted`. A call counts when it was sent after `act` began. The page can",
  "// also have sent it before, when it makes the call by itself and this run is slower than the person was. Then there are as",
  "// many of them as in the recording, and the last one counts. When `act` no longer makes its call, there is one too few.",
  "async function answersTo<T extends Wanted[]>(calls: Calls, wanted: [...T], act: () => Promise<void>): Promise<{ [K in keyof T]: Response }> {",
  "  const begun = calls.sent.length;",
  "  calls.begun = begun;",
  "  await act();",
  "  const actedAt = Date.now();",
  "  const found: Request[] = [];",
  "  const { fresh } = calls;",
  "  for (const item of wanted) {",
  "    const { call, nth = 1, isNeeded = false, isFresh = false, after, seconds = 0, isRead = false, beside = 0, like = {}, unlike = [] } = typeof item === 'string' ? { call: item } : item;",
  "    const earliest = after === undefined ? (isFresh ? fresh : 0) : answeredAt(found[after]!);",
  "    const next = () => {",
  "      const named = calls.sent.flatMap((request, at) => (at >= calls.opened && !calls.failed.has(request) && isCall(request, call) ? [{ request, at }] : []));",
  "      const alike = named.filter(({ request }) => !unlike.some((other) => asksFor(request, other)));",
  "      const isFree = ({ request }: { request: Request }) => !calls.done.has(request) && (!calls.answers.has(request) || request.timing().startTime >= earliest);",
  "      const free = alike.filter(isFree);",
  "      // An older answer can hold an old id, so for an id the test first looks a moment for a newer one.",
  "      const isFromBefore = alike.length >= nth && !call.includes('*') && (!isNeeded || Date.now() > actedAt + 2_000);",
  "      const first = (found: typeof free) => (found.find(({ at }) => at >= begun) ?? (isFromBefore ? found.at(-1) : undefined))?.request;",
  "      const wantedOne = first(free.filter(({ request }) => asksFor(request, like)));",
  "      if (wantedOne !== undefined || Date.now() < actedAt + 2_000) return wantedOne;",
  "      // What a page asks for can have changed. So after a moment any call will do that is none of the others, or that is one more than those.",
  "      const inStep = named.filter(({ at }) => at >= begun);",
  "      return first(free) ?? (inStep.length > beside ? inStep.find(isFree)?.request : undefined);",
  "    };",
  "    // A call that the page makes some time after it was opened can be still to come.",
  "    const timeout = Math.max(actedAt + 10_000 + seconds * 1_000, calls.openedAt + 20_000) - Date.now();",
  "    try {",
  `      await waitUntil(() => calls.answers.has(next()!), \`no answer to \${call}\${unlike.length === 0 ? '' : \` with \${JSON.stringify(like)}\`}\`, timeout);`,
  "    } catch (error) {",
  "      const refused = await Promise.all(found.map((request) => refusal(calls.answers.get(request)!)));",
  "      throw new Error([...refused.filter(Boolean), (error as Error).message].join('\\n')); // a refused call can be why the next one did not come",
  "    }",
  "    const request = next()!;",
  "    calls.done.add(request);",
  "    if (!asksFor(request, like)) {",
  "      calls.guessed.add(calls.answers.get(request)!);",
  `      test.info().annotations.push({ type: 'warning', description: \`Not checked: the fields of an answer to \${call}. Several calls have this name, and this one asks for something else than in the recording.\` });`,
  "    }",
  "    if (!isRead && !['GET', 'HEAD'].includes(request.method())) calls.fresh = Math.max(calls.fresh, answeredAt(request));",
  "    found.push(request);",
  "  }",
  "  return found.map((request) => calls.answers.get(request)) as { [K in keyof T]: Response };",
  "}",
  "",
  ...IS_CALL,
  ...ASKS_FOR,
];

// What ANSWERS_TO changes for a test that checks a page load: it watches the page loads too, and a wanted `page` is only one of them.
const PAGE_LOAD_CHANGES: [from: string, to: string][] = [
  [
    "if (['fetch', 'xhr'].includes(",
    "if (['fetch', 'xhr', 'document'].includes(",
  ],
  [
    "// beside: how many of those the same step sent.",
    "// beside: how many of those the same step sent. page: the number of the step, which is a page load, and status: its status.",
  ],
  [
    "beside?: number; like?:",
    "beside?: number; page?: number; status?: number; like?:",
  ],
  ["beside = 0, like = {}", "beside = 0, page, status, like = {}"],
  [
    "isCall(request, call) ? [{ request, at }]",
    "isCall(request, call) && (request.resourceType() === 'document') === (page !== undefined) ? [{ request, at }]",
  ],
  [
    `\`no answer to \${call}`,
    `\`\${page === undefined ? '' : \`Step \${page}, the page load: \`}no answer to \${call}`,
  ],
  // A page load whose status is wrong fails at once: the calls after it may never come. What the page showed is not printed.
  [
    "await Promise.all(found.map((request) =>",
    "await Promise.all(found.filter((request) => request.resourceType() !== 'document').map((request) =>",
  ],
  [
    "    calls.done.add(request);",
    "    calls.done.add(request);\n    if (page !== undefined && calls.answers.get(request)!.status() !== status) throw new Error(wrongPage(page, status, call, calls.answers.get(request)!));",
  ],
];

/** ANSWERS_TO for a test that checks a page load. Each change finds its line. */
export const forPageLoads = (lines: string[]): string[] =>
  lines.map((line) => {
    let changed = line;
    for (const [from, to] of PAGE_LOAD_CHANGES) {
      changed = changed.replace(from, to);
    }
    return changed;
  });

// Tried with Playwright 1.66: when a page moves on right after a call, Chrome has dropped the answer before Playwright can
// ask for it, in nearly every run. Holding back the page load does not help. Reading it at the response stage does.
export const KEEP_ANSWERS = [
  "// The JSON answers of the calls that are checked. When a page moves on right after a call, Chrome drops the answer before",
  "// Playwright can read it. So in Chromium each one is read here before the page gets it.",
  "const texts = new WeakMap<Response, string>();",
  "",
  "async function keepAnswers(page: Page, addresses: string[]): Promise<void> {",
  "  const devtools = await page.context().newCDPSession(page).catch(() => null);",
  "  if (devtools === null) return; // another browser",
  "  // What the page gets next, by method and address: equal calls can be under way at the same time.",
  "  const next = new Map<string, { text: string | null; body?: string }[]>();",
  "  const take = (request: Request) => {",
  `    const kept = next.get(\`\${request.method()} \${request.url()}\`) ?? [];`,
  "    return kept.splice(Math.max(0, kept.findIndex(({ body }) => body === (request.postData() ?? undefined))), 1)[0];",
  "  };",
  "  page.on('response', (response) => {",
  "    const text = take(response.request())?.text ?? null;",
  "    answered.add(response.request());",
  "    if (text !== null) texts.set(response, text);",
  "  });",
  "  const answered = new WeakSet<Request>();",
  "  page.on('requestfailed', (request) => { if (!answered.has(request)) take(request); }); // the page was left before it got the answer",
  "  devtools.on('Fetch.requestPaused', async ({ requestId, request, responseHeaders = [], responseErrorReason }) => {",
  "    const kept: { text: string | null; body?: string } = { text: null, body: request.postData };",
  `    const key = \`\${request.method} \${request.url}\`;`,
  "    if (responseErrorReason === undefined) next.set(key, [...(next.get(key) ?? []), kept]);",
  "    const isJson = responseHeaders.some(({ name, value }) => /^content-type$/i.test(name) && /json/i.test(value));",
  "    const answer = isJson ? await devtools.send('Fetch.getResponseBody', { requestId }).catch(() => null) : null;",
  "    const bytes = (body: string) => Uint8Array.from(atob(body), (char) => char.charCodeAt(0));",
  "    kept.text = answer?.base64Encoded ? new TextDecoder().decode(bytes(answer.body)) : answer?.body ?? null;",
  "    await devtools.send('Fetch.continueRequest', { requestId }).catch(() => {}); // the page can be closed by now",
  "  });",
  `  await devtools.send('Fetch.enable', { patterns: addresses.map((address) => ({ urlPattern: \`\${address}*\`, requestStage: 'Response' as const })) });`,
  "}",
  "",
  "const textOf = async (response: Response): Promise<string> => texts.get(response) ?? response.text();",
  "",
  "// An answer that is not JSON reads as null: the error of JSON.parse() quotes the answer, which can be a token.",
  "async function bodyOf(response: Response): Promise<any> {",
  "  const text = await textOf(response);",
  "  try {",
  "    return JSON.parse(text);",
  "  } catch {",
  "    return null;",
  "  }",
  "}",
  "",
];

const SAME_NUMBER = [
  "// The element was found by its number. When there are more or fewer than in the recording, it may be another one: the report says so.",
  "async function sameNumber(alike: Locator, recorded: number): Promise<void> {",
  "  await alike.first().waitFor({ state: 'attached' }); // some of them can be hidden",
  "  const found = await alike.count();",
  `  if (found !== recorded) test.info().annotations.push({ type: 'warning', description: \`\${found} elements look like this one, \${recorded} in the recording. The test may have used another one: \${alike}\` });`,
  "}",
  "",
];

const ANSWER_DIALOGS = [
  "// Answers the questions of the browser as the person did. One that was not asked in the recording gets Cancel.",
  "function answerDialogs(page: Page, answers: string[]): () => void {",
  "  const left = [...answers];",
  "  const onDialog = async (dialog: Dialog) => {",
  "    const at = left.findIndex((answer) => answer.startsWith(dialog.type()));",
  "    const [answer = ''] = at === -1 ? [] : left.splice(at, 1);",
  "    await (dialog.type() === 'alert' || answer === 'confirm: OK' ? dialog.accept() : dialog.dismiss());",
  "  };",
  "  page.on('dialog', onDialog);",
  "  return () => { page.off('dialog', onDialog); };",
  "}",
  "",
];

export const refusalHelper = (text: string): string[] => [
  "// What the server answered to a request it refused. Empty for a success: that answer can hold a token.",
  "async function refusal(response: Response): Promise<string> {",
  `  return response.ok() ? '' : \`The server answered \${response.status()}: \${await ${text}.catch(() => '')}\`;`,
  "}",
  "",
];

// ---------- what a test needs of it ----------

/** What the actions of a test need. */
export interface Parts {
  hasSecret: boolean;
  hasRows: boolean;
  isCounted: boolean;
  isAsked: boolean;
  hasCalls: boolean;
  hasRecords: boolean;
  hasNewIds: boolean;
  hasPictures: boolean;
  hasScans: boolean;
}
/** The types of Playwright that the test names. */
export const typesOf = (parts: Parts): string[] => {
  const { hasSecret, hasRows, isCounted, isAsked, hasCalls } = parts;
  const isWatched = parts.hasPictures || parts.hasScans;
  return [
    ...(isAsked ? ["Dialog"] : []),
    ...(hasSecret ? ["ElementHandle"] : []),
    ...(hasSecret || hasRows || isCounted ? ["Locator"] : []),
    ...(hasCalls || isAsked || isWatched ? ["Page"] : []),
    ...(hasCalls || hasRows || isWatched ? ["Request"] : []),
    ...(hasCalls ? ["Response"] : []),
  ];
};
/** The helpers that the test brings with it. */
export const helpersOf = (parts: Parts): string[] => [
  ...(parts.hasRecords ? RECORD_ID : []),
  ...(parts.hasSecret ? FILL_SECRET : []),
  ...(parts.hasRows || parts.hasCalls ? WAIT_UNTIL : []),
  ...(parts.hasRows ? SHOW_ROW : []),
  ...(parts.isCounted ? SAME_NUMBER : []),
  ...(parts.hasNewIds ? NEW_ID : []),
  ...(parts.isAsked ? ANSWER_DIALOGS : []),
  ...(parts.hasPictures ? PICTURES : []),
];

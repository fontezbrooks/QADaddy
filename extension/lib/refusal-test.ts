// Pure: turns steps + links into one @playwright/test test that sends the recorded chain, and next to its steps the calls
// that the API must refuse. refusals.ts says which. What the test does at a step, in this order: the refused calls, the real call, and
// the same call by the second user with its own records. So a delete is tried while the record is there, and the calls after it
// prove that the refusal was about the one thing that was wrong.
import { isGraphql, isRead, itemAt, sentAt } from './browser-plan.ts';
import { EMPTY, buildPlan, inComment, jsAccess, nothingToReplay, pathKey, planBody, requiredNames, runCommand, runFile, runIntro, stepRefs, tsMissing, tsNewValue, tsNewValues, tsVariables } from './codegen.ts';
import { expected } from './correlate.ts';
import { REASON_ONLY, REFUSAL, around, expiryHelper, needsBytes, neededValues, notSentLines, optionalAccess, requestCall, requestLines, statusCheck, timeLimit, title, valueCheck } from './playwright.ts';
import { DEFAULT_STATUSES, KINDS, NO_CHOICES, planRefusals } from './refusals.ts';
import type { SecretAt } from './plan.ts';
import type { Counts, Mark, RefusedCall, Refusals, SignIn } from './refusals.ts';
import type { Choices, HowToRun, Link, Plan, PlannedHeader, PlannedStep, PlanPart, Ref, SentStep, Step } from './types.ts';

const SECOND_VARIABLES = ['QADADDY_EMAIL_2', 'QADADDY_PASSWORD_2'];
const NOTHING_SIGNED_IN = 'no call was sent with a session, a token or a key after a sign-in.';
const ALL_OPEN = 'every call that could be tested is in "Calls not to check".';
const NO_SIGN_IN_RECORDED = 'The recording holds no sign-in with a user name and a password. So QADaddy cannot tell for sure which calls were sent signed in, and takes a call with any cookie, token or key for one. A call that is then named as open may be one that the page sends before anybody signs in. If the site signs in at another address, add that address to "Origins to keep". Then record again from the sign-in page.';
const USE_TEST_SYSTEM = 'A call that is not refused does its work. Use a test system only, and two accounts that were made for testing and share nothing.';

/** What the steps of the test are written from. `names` are the calls in words, see callName() in refusals.ts. */
interface Context { steps: Step[]; links: Link[]; plan: Plan; refusals: Refusals; names: string[] }

const quote = (text: string): string => JSON.stringify(text);
const indent = (lines: string[]): string[] => lines.map((line) => (line === '' ? '' : `  ${line}`));
const count = (number: number, word: string): string => `${number} ${word}${number === 1 ? '' : 's'}`;

/** The sign-in, which is there when a second user is. */
const signInOf = ({ signIn }: Refusals): SignIn => expected(signIn ?? undefined, 'a sign-in');

// ---------- one step, sent by somebody else ----------

// The URL parts of a step without the query parameters in `names`.
function withoutParameters(parts: PlanPart[], names: string[]): PlanPart[] {
  if (names.length === 0) return parts;
  const text = parts.map((part, index) => (typeof part === 'string' ? part : `\0${index}\0`)).join('');
  const [path, query = ''] = text.split('?');
  const kept = query.split('&').filter((parameter) => !names.includes(decodeURIComponent(itemAt(parameter.split('='), 0))));
  return `${path}${kept.length === 0 ? '' : `?${kept.join('&')}`}`.split('\0').flatMap((piece, index) => (index % 2 === 1 ? [itemAt(parts, Number(piece))] : piece === '' ? [] : [piece]));
}

/** The plan as the second user sees it: the answers it got itself are in `own`. Those of the steps in `foreign` are the first user's. */
const secondPlan = (plan: Plan, foreign: number[] = []): Plan => ({ ...plan, steps: plan.steps.map((step, index) => (foreign.includes(index) ? step : { ...step, name: `own.${step.name}` })) });

// The sign-in with the second account.
function secondSignIn({ plan, steps, links, refusals }: Context): SentStep {
  const { fieldKey } = refusals;
  const signIn = signInOf(refusals);
  const names = new Map([...signIn.passwords.map((field): [key: string, variable: string] => [fieldKey(signIn.index, field), 'QADADDY_PASSWORD_2']), [fieldKey(signIn.index, signIn.account), 'QADADDY_EMAIL_2']]);
  const secretAt: SecretAt = (where, at) => names.get(fieldKey(signIn.index, { where, at })) ?? plan.variables.get(fieldKey(signIn.index, { where, at }));
  const isTyped = ({ toStep, where, at }: Link): boolean => toStep === signIn.index && names.has(fieldKey(signIn.index, { where, at }));
  return { ...sentAt(plan, signIn.index), body: planBody(itemAt(steps, signIn.index), links.filter((link) => link.toStep === signIn.index && !isTyped(link)), secretAt) };
}

const refCode = ({ step, path }: Ref, { steps }: Plan): string => `${itemAt(steps, step).name}${optionalAccess(path)}`;
// The values that a request takes from answers to the second user.
const ownValues = (step: SentStep, bodyPlan: Plan, headerPlan: Plan): string[] => [...new Set([
  ...stepRefs({ ...step, headers: [] }).map((ref) => refCode(ref, bodyPlan)), ...stepRefs({ url: [], headers: step.headers, body: null }).map((ref) => refCode(ref, headerPlan)),
])].filter((code) => code.startsWith('own.'));

// What a refused call is, for the report: { step: 13, call: "POST /api/rooms/*/assets", isWrite: true }
function callCode(index: number, context: Context): string {
  const step = itemAt(context.steps, index);
  const { call } = context.refusals.calls.find((one) => one.index === index) ?? { call: itemAt(context.names, index) };
  return `{ step: ${index + 1}, call: ${quote(call)}, isWrite: ${!isRead(step)}${isGraphql(step) ? ', isGraphql: true' : ''}${context.refusals.isAlsoBefore(index) ? ', isAlsoBefore: true' : ''} }`;
}

const ONCE = ['...ONCE'];

// A call next to the real one has an Idempotency-Key of its own. With the same key the site could answer one of the two with the answer to the other.
const withOwnKeys = (headers: PlannedHeader[]): PlannedHeader[] => headers.map((header) => (header.newValue ? { ...header, newValue: { ...header.newValue, name: tsNewValue(header.newValue) } } : header));

// Followed, a redirect to the sign-in page would look like a call that worked. Only a step that was recorded with a redirect follows one.
const isRedirect = ({ status }: SentStep): boolean => status >= 300 && status < 400 && status !== 304;
const answeredItself = (step: SentStep): string[] => (isRedirect(step) ? [] : ['maxRedirects: 0']);

function firstUsersAttempt({ index, kind }: RefusedCall, context: Context): string[] {
  const { plan, refusals } = context;
  const step = sentAt(plan, index);
  const isWithoutSignIn = kind === KINDS[0].mark;
  const dropped = isWithoutSignIn ? refusals.headersOf(index, 'cookie', 'identity') : refusals.headersOf(index, 'token');
  const sent = { ...step, url: isWithoutSignIn ? withoutParameters(step.url, refusals.queryTokens(index)) : step.url, headers: withOwnKeys(step.headers.filter((header) => !dropped.includes(header))) };
  const client = isWithoutSignIn ? '(await nobody())' : '(await sameAsFirst())';
  return around(`await mustRefuse(run, ${quote(kind)}, call, async () => `, requestCall(sent, plan, { client, more: ONCE }), ');');
}

// { before, after }: what the second user sends before the real call, for records of the first user, and after it, for its own.
function secondUsersCalls(index: number, context: Context): { before: string[]; after: string[] } {
  const { plan, refusals } = context;
  const attempts = refusals.calls.flatMap((call) => (call.index === index && call.foreign !== undefined ? [call.foreign] : []));
  if (!refusals.own.has(index)) return { before: [], after: [] };
  const own = secondPlan(plan);
  const sent = index === signInOf(refusals).index ? secondSignIn(context) : sentAt(plan, index);
  // QADADDY_COOKIE belongs to the first user. When the site cannot do without it, the second user's own call fails and says so.
  const cookies = refusals.headersOf(index, 'cookie');
  const step = { ...sent, headers: withOwnKeys(sent.headers.filter((header) => !cookies.includes(header))) };
  const lines = attempts.flatMap((foreign) => {
    const mixed = secondPlan(plan, foreign);
    const pairs = [...new Map(stepRefs({ ...step, headers: [] }).filter((ref) => foreign.includes(ref.step)).map((ref): [place: string, ref: Ref] => [`${ref.step} ${pathKey(ref.path)}`, ref])).values()]
      .map((ref) => `[${itemAt(plan.steps, ref.step).name}${jsAccess(ref.path)}, ${refCode(ref, own)}]`);
    return [
      '{',
      `  of: [${foreign.map((at) => at + 1).join(', ')}], same: [${pairs.join(', ')}], needs: [${ownValues(step, mixed, own).join(', ')}],`,
      ...around('  send: () => ', requestCall(step, mixed, { client: 'second', headerPlan: own, more: ONCE }), ',').map((line, at) => (at === 0 ? line : `  ${line}`)),
      '},',
    ];
  });
  const start = `if (hasSecond) own.${step.name} = await asSecond(run, call, [${ownValues(step, own, own).join(', ')}], () => `;
  return {
    before: attempts.length === 0 ? [] : ['const isAsked = hasSecond && await askForOthers(run, call, [', ...indent(lines), ']);'],
    after: around(start, requestCall(step, own, { client: 'second', headerPlan: own, more: answeredItself(step) }), attempts.length === 0 ? ');' : ', isAsked);'),
  };
}

// ---------- one step ----------

function stepLines(step: PlannedStep, index: number, context: Context): string[] {
  const { plan, refusals, steps } = context;
  if (step.leftOut !== undefined) return [`await test.step.skip(${quote(step.leftOut)}, async () => {});`, ''];
  const attempts = refusals.calls.filter((call) => call.index === index);
  const needed = neededValues(index, plan);
  const isAnySuccess = step.status < 200 || (step.status >= 300 && step.status < 400);
  const [isRight, isWrong, wanted] = isAnySuccess ? ['response.ok()', '!response.ok()', 'a success'] : [`response.status() === ${step.status}`, `response.status() !== ${step.status}`, String(step.status)];
  const afterLeak = `cameAfterALeak(run, ${index + 1}, response.status(), ${quote(wanted)})`;
  const second = secondUsersCalls(index, context);
  const lines = [
    ...notSentLines(step),
    ...(attempts.length > 0 || refusals.own.has(index) ? [`const call = ${callCode(index, context)};`] : []),
    ...attempts.filter(({ foreign }) => foreign === undefined).flatMap((attempt) => firstUsersAttempt(attempt, context)),
    ...second.before,
    ...requestLines(step, plan, 'first', attempts.length > 0 ? answeredItself(step) : []),
    ...(needed.length > 0
      ? [`if (${isWrong} && ${afterLeak}) throw new Error(${quote(`The test stops here: later steps need the answer of step ${index + 1}.`)});`, statusCheck(step, plan)]
      : [`if (${isRight} || !${afterLeak}) ${statusCheck(step, plan)}`]),
    ...(attempts.length > 0 && isGraphql(itemAt(steps, index)) ? ['expect(await graphqlResult(response), "what GraphQL answered to the real call").toBe("data");'] : []),
    ...(needed.length > 0 ? ['const body = await response.json().catch(() => null);', ...needed.map((value) => valueCheck(value))] : []),
    ...second.after,
    ...(needed.length > 0 ? ['return body;'] : []),
  ];
  return [`${needed.length > 0 ? `const ${step.name} = ` : ''}await test.step(${quote(title(step, index, plan))}, async () => {`, ...indent(lines), '});', ''];
}

// ---------- the helpers of the test ----------

const statusesCode = (statuses: Choices['statuses']): string => `const REFUSED = { ${KINDS.map(({ id, mark }) => `${quote(mark)}: [${(statuses[id] ?? DEFAULT_STATUSES[id]).join(', ')}]`).join(', ')} };`;

const HELPERS = String.raw`
// A jar without cookies, and nothing of the settings of the project: each call is sent by exactly one user, or by nobody.
const CLEAN = { storageState: { cookies: [], origins: [] }, extraHTTPHeaders: {} };
// A call that must be refused is not sent on to another page, and is given up after 10 seconds.
const ONCE = { maxRedirects: 0, timeout: 10_000 };
const SIGN_IN_PAGE = /\b(log|sign)[-_]?(in|on)\b|\b(auth|oauth2?|sso|saml|cas)\b/i;
// The words with which GraphQL refuses. Other errors say that the call was wrong, or that the site broke.
const GRAPHQL_REFUSAL = /un-?auth|not[ _](auth|allowed|permitted|found|signed in|logged in)|forbidden|denied|permission|(sign|log)[ _-]?in\b|(does not|doesn't) exist|csrf/i;

type Kind = keyof typeof REFUSED;
type Call = { step: number; call: string; isWrite: boolean; isGraphql?: true; isAlsoBefore?: true };
// What went on so far. leaks: the writes that were not refused, so they did their work. untested: what the second user
// could not be used for, because of problem.
// alone: what the site answered to the last call without sign-in.
type Run = { alone: string; leaks: string[]; untested: string[]; problem: string; isSecondOut: boolean };
type Attempt = { of: number[]; same: [unknown, unknown][]; needs: unknown[]; send: () => Promise<APIResponse> };

const ABOUT = {
  'no sign-in': {
    name: 'without sign-in', box: 'Without sign-in', sent: 'with no cookie, no token and no key',
    read: 'anyone can read this without signing in', write: 'anyone can do this without signing in', open: 'If this call is meant to be open to everyone',
  },
  'no CSRF token': {
    name: 'without the CSRF token', box: 'Without the CSRF token', sent: 'by the first user, signed in, without the CSRF token',
    read: '', write: 'another website can make the browser of a signed-in user send this call', open: 'If this call is meant to be open without a token',
  },
  'other user': {
    name: 'as another user', box: "Another user's record", sent: 'by the second user, signed in with QADADDY_EMAIL_2,',
    read: 'one user can read what belongs to another user', write: 'one user can change what belongs to another user', open: 'If this record is meant to be open to other users, or both accounts are in one team',
  },
};

const isMissing = (value: unknown) => value === undefined || value === null || value === '';

// Notes a problem and goes on, so that one run names all of them.
function report(found: string, message: string): void {
  expect.soft(found, message).toBe('refused');
}

// False for null, [], { data: [] } and the like.
function holds(value: any): boolean {
  return value !== null && typeof value === 'object' ? Object.entries(value).some(([key, item]) => key !== '__typename' && holds(item)) : !isMissing(value);
}

// An answer of GraphQL has errors, or data that can be null. An error page or other JSON has neither.
function isGraphqlAnswer(answer: any): boolean {
  const { data, errors } = answer ?? {};
  if (!Array.isArray(errors ?? [])) return false;
  return errors?.length > 0 || data === null || holds(data) || (typeof data === 'object' && !Array.isArray(data));
}

// GraphQL answers 200 to a refused call too, with errors or with nothing but null. What is no answer of GraphQL proves nothing.
async function graphqlResult(response: APIResponse): Promise<'data' | 'empty' | 'refused' | 'failed' | 'unclear' | 'no GraphQL'> {
  const answers: any[] = [await response.json().catch(() => undefined)].flat();
  if (answers.length === 0 || !answers.every(isGraphqlAnswer)) return 'no GraphQL';
  const errors = answers.flatMap((answer) => answer?.errors ?? []);
  const hasData = answers.some((answer) => holds(answer?.data));
  if (errors.length === 0) return hasData ? 'data' : 'empty';
  if (hasData) return 'unclear';
  return errors.every((error) => GRAPHQL_REFUSAL.test([error?.extensions?.code, error?.message].join(' '))) ? 'refused' : 'failed';
}

const REASONS: Record<number, string> = {
  400: 'It says that the call was wrong in another way, so it does not show whether the site looks at this.',
  401: 'It says that the caller is not signed in, so it does not show whether the site looks at this.',
  408: 'The call took too long.',
  422: 'It says that the call was wrong in another way, so it does not show whether the site looks at this.',
  429: 'The site got too many calls in a short time. Run the test again later.',
};

const NOT_CLEAR = {
  empty: 'It holds no data and no error.',
  failed: 'It holds an error of GraphQL that does not say that the call is refused, and no data. So nothing was given away, but it does not show whether the site looks at this.',
  unclear: 'It holds data next to GraphQL errors.',
  'no GraphQL': 'It is no GraphQL answer, perhaps an error page, so it does not show whether the call was refused.',
};

// { result, why } of a call that must be refused. why is for people, and never holds what the site answered: that can be a secret.
async function judge(response: APIResponse, kind: Kind, { isWrite, isGraphql }: Call): Promise<{ result: string; why: string }> {
  const status = response.status();
  const statuses: number[] = REFUSED[kind];
  if (statuses.includes(status)) return { result: 'refused', why: '' };
  if (status >= 300 && status < 400) {
    const { location = '' } = response.headers();
    const target = URL.canParse(location, response.url()) ? new URL(location, response.url()) : null;
    const place = target === null ? 'an address it did not name' : target.host + target.pathname;
    if (kind === 'no sign-in' && target !== null && SIGN_IN_PAGE.test(place)) return { result: 'refused', why: '' };
    return { result: 'unclear', why: 'The call was sent on to ' + place + ', which the test did not open.' };
  }
  if (response.ok() && isGraphql) {
    const found = await graphqlResult(response);
    if (found === 'refused' || (found === 'empty' && !isWrite)) return { result: 'refused', why: '' };
    if (found !== 'data') return { result: 'unclear', why: found === 'failed' && isWrite ? 'It holds GraphQL errors that do not say that the call is refused. A write can have done its work all the same.' : NOT_CLEAR[found] };
  }
  if (response.ok()) return { result: 'let through', why: holds(await response.json().catch(() => 'a text')) ? '' : ' The answer was empty, so perhaps nothing was given away.' };
  return { result: 'unclear', why: status >= 500 ? 'That means that the site itself failed.' : REASONS[status] ?? '' };
}

// An answer without what differs each time: the time, the number of the request.
const withoutNumbers = (text: string) => text.replace(/[0-9a-f]{8,}|\d+/gi, '');

// A site can look at the token before it looks at the sign-in. The token of a session that is not there is wrong too, so the
// call without sign-in was then refused for that.
function reportTokenFirst(step: number, call: string): string {
  report('unclear', [
    'Step ' + step + ', ' + call + ': it is not clear whether this is refused without sign-in.', 'The site gave the same answer as to the call without the CSRF token, so it may have looked at the token only.',
    'Look at the site by hand. To leave the call out, add this to "Calls not to check" in the QADaddy panel and save the recording again:\n  no sign-in: ' + call,
  ].join('\n'));
  return 'refused';
}

// Sends a call that the site must refuse, and reports it when the site does not. of are the steps that made the records of the first user.
async function mustRefuse(run: Run, kind: Kind, { step, call, ...more }: Call, send: () => Promise<APIResponse>, of: number[] = []): Promise<string> {
  const about = ABOUT[kind];
  const record = of.length === 0 ? '' : ' with the record of the first user from step ' + of.join(' and step ');
  return test.step(about.name + (record === '' ? '' : ',' + record), async () => {
    let status = 0;
    let isSameAnswer = false;
    const { result, why } = await send().then(async (response) => {
      status = response.status();
      const answer = step + ' ' + status + ' ' + withoutNumbers(await response.text().catch(() => ''));
      isSameAnswer = answer === run.alone;
      if (kind === 'no sign-in') run.alone = answer;
      return judge(response, kind, { step, call, ...more });
    }, (error: Error) => ({ result: 'unclear', why: 'The reason: ' + error.message.split('\n')[0] }));
    if (result === 'refused' && (kind !== 'no CSRF token' || !isSameAnswer)) return result;
    if (result === 'refused') return reportTokenFirst(step, call);

    const answered = 'It was sent ' + about.sent + record + (status === 0 ? ', and there was no answer.' : ', and the site answered ' + status + '.') + ' A refusal is ' + REFUSED[kind].join(' or ') + '.';
    const mark = 'add this to "Calls not to check" in the QADaddy panel and save the recording again:\n  ' + kind + ': ' + call;
    const name = 'Step ' + step + ', ' + call;
    if (result === 'let through') {
      report('let through', [name + ', was NOT refused ' + about.name + '.', answered + why, ...(more.isAlsoBefore && kind === 'no sign-in' ? [ALSO_BEFORE] : []), 'If that is a mistake of the site, it is a security bug: ' + (more.isWrite ? about.write : about.read) + '.', about.open + ', ' + mark].join('\n'));
      if (more.isWrite) run.leaks.push('step ' + step + ' ' + about.name);
      return result;
    }
    const canBeAdded = status >= 300 && status < 500 && ![400, 408, 422, 429].includes(status);
    report('unclear', [
      name + ': it is not clear whether this is refused ' + about.name + '.', answered, why, afterLeaks(run),
      canBeAdded ? 'If this is how the site refuses, add ' + status + ' to the statuses of "' + about.box + '" in the QADaddy panel.' : '', 'If this call need not be tested, ' + mark,
    ].filter((line) => line !== '').join('\n'));
    return result;
  }, { box: true });
}

const ALSO_BEFORE = 'The page sends this call before the sign-in too, so it may be open on purpose. Look whether it answers more for these values than anybody may see.';

const afterLeaks = (run: Run) => (run.leaks.length === 0 ? '' : 'This can come from a call that should have been refused and went through before it: ' + run.leaks.join(', ') + '.');

// True when the real call failed after another one went through that should have been refused. That one did its work, so this
// step is not to blame, and the test goes on.
function cameAfterALeak(run: Run, step: number, status: number, wanted: string): boolean {
  if (run.leaks.length === 0) return false;
  const here = run.leaks.filter((leak) => leak.startsWith('step ' + step + ' '));
  report('not checked', 'Step ' + step + ' itself then answered ' + status + ' instead of ' + wanted + '. ' + afterLeaks(here.length > 0 ? { ...run, leaks: here } : run) + ' Repair that first.');
  return true;
}
`.split('\n');

const SECOND_HELPERS = String.raw`
// The second user asks for records of the first one. False when it could not ask, because it has no values of its own to do so.
async function askForOthers(run: Run, call: Call, attempts: Attempt[]): Promise<boolean> {
  let isAsked = true;
  for (const { of, same, needs, send } of attempts) {
    if (same.some(([first, own]) => !isMissing(own) && String(first) === String(own))) {
      report('not checked', 'Step ' + call.step + ', ' + call.call + ', is not tested as another user. Both accounts were given the same record by step ' + of.join(' and step ') + ', so it does not belong to the first user alone. Use two accounts that share nothing.');
    } else if (run.isSecondOut || needs.some(isMissing)) isAsked = false;
    else await mustRefuse(run, 'other user', call, send, of);
  }
  return isAsked;
}

// The second user does a step with its own records, and gets the answer. Only when that works do the refusals it got before prove
// something. isAsked is given for a step where it asked for records of the first user.
async function asSecond(run: Run, call: Call, needs: unknown[], send: () => Promise<APIResponse>, isAsked?: boolean): Promise<any> {
  const canSend = !run.isSecondOut && !needs.some(isMissing);
  const response = canSend ? await send().catch(() => null) : null;
  const found = response !== null && call.isGraphql ? await graphqlResult(response) : 'data';
  const isRight = response !== null && response.ok() && (found === 'data' || (['empty', 'no GraphQL'].includes(found) && isAsked === undefined));
  if (isAsked !== undefined && !(isRight && isAsked)) run.untested.push('step ' + call.step + ', ' + call.call);
  if (isRight) return response.json().catch(() => null);

  const isSignIn = call.step === SIGN_IN_STEP;
  run.isSecondOut ||= isSignIn;
  const why = !canSend ? 'an earlier answer gave it no value for this call.' : response === null ? 'there was no answer.' : 'the site answered ' + response.status() + '. ' + (isSignIn ? 'Check QADADDY_EMAIL_2 and QADADDY_PASSWORD_2.' : afterLeaks(run) || 'Use a second account that may do the same as the first.');
  run.problem ||= 'The second user could not do step ' + call.step + ' (' + call.call + ') itself: ' + why;
  return undefined;
}
`.split('\n');

// ---------- the test ----------

const noTest = (reason: string): RefusalTest => ({ text: `// No refusal test: ${inComment(reason)}\n`, run: null, calls: [], notes: [], noSignIn: '', counts: null, summary: '', second: { calls: 0, reason: '', firstAddress: null }, needed: [] });

/** Who the first user is: the `name` of the variable for the address, or null, and the address as it was recorded. */
interface FirstAddress { name: string | null; value: string }
/** A refusal test and what to say about it, see generateRefusalTest(). */
export interface RefusalTest {
  text: string;
  run: HowToRun | null;
  calls: RefusedCall[];
  notes: string[];
  noSignIn: string;
  counts: Counts | null;
  summary: string;
  second: { calls: number; reason: string; firstAddress: FirstAddress | null };
  needed: string[];
}

const listed = (words: string[]): string => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`);
const ABOUT_KIND: Record<Mark, string> = { 'no sign-in': 'without sign-in', 'no CSRF token': 'without the CSRF token', 'other user': 'as another user' };

// How many of the recorded calls are tested, and what became of the others.
function summaryOf({ steps, tested, repeated, leftOut, open, early, notSignedIn, notReplayed }: Counts): string {
  const are = (number: number, word = ''): string => `${number}${word} ${number === 1 ? 'is' : 'are'}`;
  const were = (number: number): string => `${number} ${number === 1 ? 'was' : 'were'}`;
  return [
    `Of ${count(steps, 'recorded call')} ${are(tested)} tested.`,
    ...(repeated > 0 ? [`${are(repeated, ' more')} exactly the same as a tested one.`] : []),
    ...(leftOut > 0 ? [`${are(leftOut)} left out, and the reasons are listed.`] : []),
    ...(open > 0 ? [`${are(open)} in "Calls not to check".`] : []),
    ...(early > 0 ? [early === 1 ? '1 is the sign-in.' : `${early} came before the sign-in or are the sign-in.`] : []),
    ...(notSignedIn > 0 ? [`${were(notSignedIn)} sent without a session, a token or a key.`] : []),
    ...(notReplayed > 0 ? [`${notReplayed} cannot be replayed.`] : []),
  ].join(' ');
}

// Who the first user is: a variable, or the user name as it was recorded.
function firstAddress({ plan, refusals }: Context): FirstAddress {
  const signIn = signInOf(refusals);
  const name = plan.variables.get(refusals.fieldKey(signIn.index, signIn.account));
  return { name: name ?? null, value: String(signIn.account.value) };
}

/**
 * The refusal test of a chain: { text, run, calls, notes, noSignIn, counts, summary, second, needed }. `calls` are those it sends that must be refused, as
 * { index, kind, call }. `notes` are lines about what is not tested. `noSignIn` says what it means that
 * the recording holds no sign-in, or is ''. `counts` are the recorded calls by what became of them, and `summary` is that in words. `second` is { calls, reason, firstAddress }: how many calls need a second
 * account, why there can be none, and the address it must differ from. `again` is the command line that made the test, when one did. `run` is null when there is nothing to test, and `text` then says why.
 */
export function generateRefusalTest(steps: Step[], links: Link[], { redact = true, choices = NO_CHOICES, again }: { redact?: boolean; choices?: Choices; again?: string | undefined } = {}): RefusalTest {
  if (steps.length === 0) return { ...noTest(''), text: `// ${EMPTY}\n` };
  const plan = buildPlan(steps, links, redact);
  if (plan.sent.length === 0) return { ...noTest(''), text: nothingToReplay(plan, '//') };
  if (plan.blocked.length > 0) return noTest(plan.blocked.join(' '));
  const refusals = planRefusals(steps, links, plan, choices);
  const { calls, notes, second, own, counts } = refusals;
  const noSignIn = refusals.signIn === null ? NO_SIGN_IN_RECORDED : '';
  if (calls.length === 0) return { ...noTest(refusals.isAllOpen ? ALL_OPEN : NOTHING_SIGNED_IN), notes, noSignIn };

  const context: Context = { steps, links, plan, refusals, names: refusals.names };
  const kinds = KINDS.map(({ mark }) => mark).filter((mark) => calls.some(({ kind }) => kind === mark));
  const alone = kinds.filter((kind) => kind !== 'other user').map((kind) => ABOUT_KIND[kind]);
  const hasOthers = second.calls > 0;
  const address = hasOthers ? firstAddress(context) : null;
  const options = { more: hasOthers ? SECOND_VARIABLES : [], again };
  const run = { file: runFile('refusals'), intro: runIntro('refusals', again), command: runCommand('refusals', plan, redact, null, options) };
  const name = `refuses calls ${listed(alone)}`;
  const summary = summaryOf(counts);
  const skipped = (words: string): string => `test.skip(${words}, () => {});`;

  const text = [
    `// Generated by QADaddy: replays ${count(plan.sent.length, 'recorded request')}, and sends ${count(calls.length, 'call')} next to them that the API must refuse.`,
    `// ${USE_TEST_SYSTEM}`,
    `// ${run.intro}  ${inComment(run.command)}`,
    '// A Playwright trace holds all this test sends and receives, secrets too, and its HTML report can hold request headers. Share neither.',
    `// ${summary}`,
    ...(noSignIn === '' ? [] : [`// ${noSignIn}`]),
    ...(notes.length > 0 ? ['// Not tested:', ...notes.map((note) => `//   ${inComment(note)}`)] : []),
    "import { test, expect, type APIResponse } from '@playwright/test';",
    '',
    'declare const process: { env: Record<string, string | undefined> };',
    ...(plan.sent.some(needsBytes) ? ['declare const Buffer: { from(text: string): any };'] : []),
    '',
    statusesCode(choices.statuses),
    ...(hasOthers ? [
      `const SIGN_IN_STEP = ${signInOf(refusals).index + 1};`,
      `const missingNames = [${SECOND_VARIABLES.map(quote).join(', ')}].filter((name) => !process.env[name]);`,
      'const hasSecond = missingNames.length === 0;',
      `if (!hasSecond) ${skipped(`\`NOT tested as another user: ${count(second.calls, 'call')}. Set \${missingNames.join(' and ')} to a second test account.\``)}`,
    ] : []),
    ...(second.reason === '' ? [] : [skipped(quote(`NOT tested as another user: ${second.reason}`))]),
    '',
    `${alone.length > 0 ? '' : 'if (hasSecond) '}test(${hasOthers ? `\`${alone.length > 0 ? name : 'refuses calls'}\${hasSecond ? '${alone.length > 0 ? ', and' : ''} as another user' : ''}\`` : quote(name)}, async ({ playwright }) => {`,
    ...indent([
      timeLimit(plan.sent.length + calls.length + own.size),
      ...tsVariables(plan, redact),
      ...tsNewValues(plan),
      ...(address !== null ? [
        "const QADADDY_EMAIL_2 = process.env.QADADDY_EMAIL_2 ?? '';",
        "const QADADDY_PASSWORD_2 = process.env.QADADDY_PASSWORD_2 ?? '';",
        `if (QADADDY_EMAIL_2.trim().toLowerCase() === ${address.name ?? quote(address.value)}.trim().toLowerCase()) throw new Error(${quote(SAME_ACCOUNT)});`,
      ] : []),
      "const run: Run = { alone: '', leaks: [], untested: [], problem: '', isSecondOut: false };",
      'const newContext = playwright.request.newContext.bind(playwright.request);',
      'const first = await newContext(CLEAN);',
      ...(kinds.includes('no sign-in') ? ['const nobody = () => newContext(CLEAN);'] : []),
      ...(kinds.includes('no CSRF token') ? ['// A copy of the cookies, so that an answer that ends the session does not end the one of this test.', 'const sameAsFirst = async () => newContext({ ...CLEAN, storageState: await first.storageState() });'] : []),
      ...(hasOthers ? ['const second = await newContext(CLEAN);', '// What the API answered to the second user, by step.', 'const own: Record<string, any> = {};'] : []),
      '',
      ...plan.steps.flatMap((step, index) => stepLines(step, index, context)).slice(0, -1),
      ...(hasOthers ? ['', "if (run.untested.length > 0) report('not checked', `NOT tested as another user: ${run.untested.join('; ')}.\\n${run.problem}`);"] : []),
    ]),
    '});',
    ...HELPERS,
    ...(hasOthers ? SECOND_HELPERS.slice(1) : []),
    ...tsMissing(plan, redact),
    ...REFUSAL,
    ...(plan.expiring.length > 0 ? expiryHelper('refusals', plan, redact, options) : []),
    ...REASON_ONLY,
  ].join('\n');
  return { text, run, calls, notes, noSignIn, counts, summary, second: { ...second, firstAddress: address }, needed: requiredNames(plan, true) };
}

export const SAME_ACCOUNT = 'QADADDY_EMAIL_2 is the account of the first user. Set it to another account, or a call as another user proves nothing.';

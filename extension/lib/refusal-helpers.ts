// The code that each refusal test has in it: the functions that send a call as somebody else and say what its answer means.

// ---------- the helpers of the test ----------

export const HELPERS = String.raw`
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
`.split("\n");

export const SECOND_HELPERS = String.raw`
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
`.split("\n");

// What changes in the helpers of a test that has a page load, a sign-in form that reloads the page: its call says that it is one, the
// second user's page load succeeds with its redirect too, and its answer is the fields of the forms of the page, read by inputsOf().
const PAGE_CHANGES: [string, string][] = [
  [
    "isAlsoBefore?: true };",
    "isAlsoBefore?: true; isPage?: true; forms?: Parameters<typeof inputsOf>[1] };",
  ],
  [
    "response !== null && response.ok() && (found",
    "response !== null && (response.ok() || (call.isPage === true && response.status() < 400)) && (found",
  ],
  [
    "if (isRight) return response.json().catch(() => null);",
    "if (isRight) return call.isPage ? inputsOf(await response.text(), call.forms) : response.json().catch(() => null);",
  ],
];

/** `lines` of HELPERS or SECOND_HELPERS for a test that has a page load. */
export const withPages = (lines: string[]): string[] =>
  lines.map((line) => {
    let changed = line;
    for (const [from, to] of PAGE_CHANGES) {
      changed = changed.replace(from, to);
    }
    return changed;
  });

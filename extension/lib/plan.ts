// Pure: the plan of a script, made from steps + links (from correlate.ts), and what every generator says of it: how to run it, which
// variables it needs, and a step in words. The generators turn the plan into a language: codegen.ts, bash.ts and playwright.ts.
import { correlate, expected, formFields, isIdLike, leaves, parseJson } from './correlate.ts';
import { SECRET_FIELD, isSendable, ruleOf } from './headers.ts';
import type {
  Blocked, CommandOptions, ExpiringToken, HowToRun, JsonPath, Link, NamedValue, Output, Place, Plan, PlanPart, PlannedBase, PlannedBody, PlannedHeader, PlannedSecret,
  PlannedStep, Ref, RequestField, SecretField, SentStep, Step, Target,
} from './types.ts';

export { SECRET_FIELD, SECRET_HEADER } from './headers.ts';
/**
 * Begins the name of each variable whose value goes to the site, so that a script never takes a value that the computer has for something
 * else, such as GITHUB_TOKEN. Always put in front, also of a name that begins with it: so two names that differ stay apart.
 */
export const PREFIX = 'QADADDY_';
// Names a secret field must not take: bash sets PWD and OLDPWD itself, so they are never "not
// set", and the bash script keeps responses and the values read from them in R1, R1_DATA_ID...
// The script's own variables are out too: the cookie jar, the base URLs, the cookie and the address. Since there is PREFIX, only the
// last two could still meet a field. The others stay, so that each name is the one of before with PREFIX in front.
const TAKEN_VARIABLE = /^(PWD|OLDPWD|R\d+(_.*)?|JAR(_\d+|_DIR)?|(BASE_URL|COOKIE|EMAIL)(_\d+)?)$/;
// A step that sends one of these signs in: its address becomes QADADDY_EMAIL and its response is not printed.
export const PASSWORD_FIELD = /pass(word|wd|phrase|code)|pwd/i;
const EMAIL = `${PREFIX}EMAIL`;
const COOKIE = `${PREFIX}COOKIE`;
const EMAIL_FIELD = /^e-?mail(_?address)?$/i;
/** The variable for the address of a sign-in, which is no secret. */
export const ADDRESS_VARIABLE = new RegExp(`^${EMAIL}(_\\d+)?$`);
const COOKIE_HEADER = /^cookie$/i;
const ORIGIN_HEADER = /^origin$/i;
const HIDDEN_RESPONSE = 'it can hold a session token';
const HIDDEN_SOURCE = 'a later step sends a value from it in a secret header';
const ACCEPT_HEADER = /^accept$/i;
export const PLAIN_SEGMENT = /^[A-Za-z0-9_.~-]*$/;
const HTTP_ORIGIN = /^https?:\/\//i;
export const JS_IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** True for a header the script sends exactly as recorded, and does not read from an environment variable. */
export const isHardCodedHeader = (header: NamedValue): boolean => ruleOf(header) === 'recorded';
const isSecretHeader = (header: NamedValue): boolean => ruleOf(header) === 'secret';

// "*/*" is what curl, fetch and Playwright send by themselves.
const isWorthSending = (accept: string): boolean => isSendable(accept) && accept.trim() !== '*/*';

/** The lowest Node that runs a .mts file without a flag. Node 23 does so from 23.6: https://nodejs.org/api/typescript.html */
export const LOWEST_NODE = '22.18';
// .mts, not .ts: Node then reads the script as a module whatever package.json is nearby.
export const RUN: Record<Output, { file: string; where?: string; program: string; needs: string }> = {
  typescript: { file: 'chain.mts', program: 'node', needs: `Node ${LOWEST_NODE} or newer (on Node 23: 23.6 or newer)` },
  bash: { file: 'chain.sh', program: 'bash', needs: 'curl 7.76 or newer and jq' },
  // 1.50 has test.step.skip. Playwright runs a test only from the project's test folder.
  playwright: { file: 'chain.spec.ts', where: ' in the test folder of your project', program: 'npx playwright test', needs: '@playwright/test 1.50 or newer' },
  refusals: { file: 'refusals.spec.ts', where: ' in the test folder of your project', program: 'npx playwright test', needs: '@playwright/test 1.50 or newer' },
  browser: { file: 'clicks.spec.ts', where: ' in the test folder of your project', program: 'npx playwright test', needs: '@playwright/test 1.50 or newer and its Chromium (npx playwright install chromium)' },
};

export const EMPTY = 'No requests to replay: none was recorded, or "Origins to keep" hides them all.';
const ALL_LEFT_OUT = 'No requests to replay: every recorded request was left out.';
const BLOCKED = 'This chain cannot be replayed as recorded.';
// Where a request holds a value, in words.
const PLACES: Record<Place['where'], string> = { path: 'URL path', query: 'query string', body: 'body', form: 'body', header: 'headers' };

// ---------- plan: the language-neutral shape every generator renders ----------

export const pathKey = (path: JsonPath | number): string => JSON.stringify(path);

// A ref is "the value at `path` in the response of step `step`".
function toRef(link: Link): Ref {
  const inBody = link.where === 'body';
  return {
    step: link.fromStep,
    path: link.fromPath,
    cast: inBody && link.toType !== link.fromType ? link.toType : null,
    asNumber: inBody && link.toType === 'number',
  };
}

function mergeStrings(parts: PlanPart[]): PlanPart[] {
  return parts.reduce<PlanPart[]>((merged, part) => {
    const last = merged.at(-1);
    return typeof part === 'string' && typeof last === 'string' ? [...merged.slice(0, -1), last + part] : [...merged, part];
  }, []);
}

const joinParts = (groups: PlanPart[][], separator: string): PlanPart[] => groups.flatMap((group, index) => (index === 0 ? group : [separator, ...group]));

// The variable for the value at a place of a step, when that is a secret.
export type SecretAt = (where: Place['where'], at: JsonPath | number) => string | undefined;

// The URL after the origin as a list of literal strings, refs and secrets ({ secret: variable name }).
function urlParts(step: Step, stepLinks: Link[], secretAt: SecretAt): PlanPart[] {
  const url = new URL(step.url);
  const refAt = (where: 'path' | 'query', at: number): Ref | null => {
    const link = stepLinks.find((candidate) => candidate.where === where && candidate.at === at);
    if (!link) return null;
    // A plain id is put into a path as it is. One with "/" or ":" in it is percent-encoded, as it was recorded.
    return where === 'path' && !PLAIN_SEGMENT.test(link.value) ? { ...toRef(link), encoded: true } : toRef(link);
  };
  const segments = url.pathname.split('/').map((segment, index) => [refAt('path', index) ?? segment]);
  const params = [...url.searchParams].map(([name, value], index): PlanPart[] => {
    const ref = refAt('query', index);
    const secret = secretAt('query', index);
    // A linked value is percent-encoded like a secret: the value a replay gets back may hold "&" or "+".
    return [`${encodeURIComponent(name)}=`, ref ? { ...ref, encoded: true } : secret ? { secret } : encodeURIComponent(value)];
  });
  return mergeStrings([...joinParts(segments, '/'), ...(params.length > 0 ? ['?', ...joinParts(params, '&')] : [])]);
}

export function planBody(step: Step, stepLinks: Link[], secretAt: SecretAt): PlannedBody | null {
  if (step.body === null || step.body === '') return null;
  const json = parseJson(step.body);
  if (json === null || typeof json !== 'object') return planForm(step, step.body, stepLinks, secretAt);
  const refs = new Map(stepLinks.filter((link) => link.where === 'body').map((link): [key: string, ref: Ref] => [pathKey(link.at), toRef(link)]));
  const secrets = new Map(leaves(json).flatMap(({ path }): [key: string, variable: string][] => {
    const secret = secretAt('body', path);
    return secret ? [[pathKey(path), secret]] : [];
  }));
  return { json, refs, secrets };
}

// A form or multipart body as literal text, refs and secrets. Text that is not replaced stays as recorded.
function planForm(step: Step, body: string, stepLinks: Link[], secretAt: SecretAt): PlannedBody {
  const form = formFields(step);
  const replaced = (form?.fields ?? []).flatMap(({ start, end }, at) => {
    const link = stepLinks.find((candidate) => candidate.where === 'form' && candidate.at === at);
    const secret = secretAt('form', at);
    const value = link ? toRef(link) : secret ? { secret } : null;
    return value === null ? [] : [{ start, end, value }];
  });
  if (form === null || replaced.length === 0) return { raw: body };
  const endOf = (index: number): number => expected(replaced.at(index), 'a value that is replaced').end;
  const parts = replaced.flatMap(({ start, value }, index) => [body.slice(index === 0 ? 0 : endOf(index - 1), start), value]);
  return { parts: mergeStrings([...parts, body.slice(endOf(-1))]), encoded: form.encoded };
}

function stepName(step: Step, index: number, stepLinks: Link[]): string {
  const linked = new Set(stepLinks.filter((link) => link.where === 'path').map((link) => link.at));
  const segments = new URL(step.url).pathname.split('/');
  const word = segments.findLast((segment, at) => segment !== '' && !linked.has(at) && !isIdLike(segment)) ?? '';
  const camel = word.replace(/[^A-Za-z0-9]+(.)?/g, (_, next?: string) => (next ? next.toUpperCase() : '')).replace(/^[^A-Za-z]+/, '');
  return camel === '' ? `step${index + 1}` : `${camel.charAt(0).toLowerCase()}${camel.slice(1)}${index + 1}`;
}

const plainName = (text: string): string => text.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
const NEW_KEY = 'IDEMPOTENCY_KEY';
/** Why a script makes such a key itself, for a comment. */
export const NEW_IN_EACH_RUN = 'New in each run: to the recorded key the site gives the recorded answer again, or it refuses the call.';

// A header must not take the variable of the cookie or of the address either.
function secretName(header: string): string {
  const name = plainName(header);
  return `${PREFIX}${TAKEN_VARIABLE.test(name) ? 'SECRET_' : ''}${name}`;
}

// ["user", "apiKey"] -> QADADDY_USER_API_KEY. Always a name both bash and TypeScript accept.
export function fieldVariable(keys: string[]): string {
  const name = plainName(keys.join('_').replace(/([a-z0-9])([A-Z])/g, '$1_$2')).replace(/^_+|_+$/g, '');
  return `${PREFIX}${/^[A-Z]/.test(name) && !TAKEN_VARIABLE.test(name) ? name : `SECRET_${name}`}`;
}

export const fieldKey = (stepIndex: number, where: Place['where'], at: JsonPath | number): string => `${stepIndex}:${where}:${pathKey(at)}`;

/** Every value in the query, the JSON body and the form of a step, with the names it stands under: the form field user[password] has two. */
export const requestFields = (step: Step): RequestField[] => [
  ...[...new URL(step.url).searchParams].map(([name, value], at): RequestField => ({ where: 'query', at, keys: [name], value })),
  ...leaves(parseJson(step.body)).map(({ value, path }): RequestField => ({ where: 'body', at: path, keys: path.filter((key) => typeof key === 'string'), value })),
  ...(formFields(step)?.fields ?? []).map(({ name, value }, at): RequestField => ({ where: 'form', at, keys: name.split(/[[\]]+/).filter(Boolean), value })),
];

/**
 * The query parameters, JSON body fields and form fields that hold a secret: a non-empty string
 * under a secret-looking name. A linked value is never one, because it comes from an earlier response.
 * `name` is built from the nearest secret-looking key outwards: { tokens: { access } } -> QADADDY_TOKENS_ACCESS,
 * and the form field user[password] -> QADADDY_PASSWORD.
 * In the body of a step that sends a password, the address (email) is listed too, as `optional`:
 * it is not hidden, it is a variable whose default is the recorded address.
 */
export function secretFields(steps: Step[], links: Link[]): SecretField[] {
  return steps.flatMap((step, index) => {
    const isLinked = ({ where, at }: RequestField): boolean => links.some((link) => link.toStep === index && link.where === where && pathKey(link.at) === pathKey(at));
    const isUsable = (field: RequestField): field is RequestField & { value: string } => typeof field.value === 'string' && field.value !== '' && !isLinked(field);
    const usable = requestFields(step).filter(isUsable);
    const isSecret = ({ keys }: RequestField): boolean => keys.some((key) => SECRET_FIELD.test(key));
    const signsIn = usable.some((field) => field.where !== 'query' && isSecret(field) && field.keys.some((key) => PASSWORD_FIELD.test(key)));
    return usable.flatMap((field): SecretField[] => {
      const { where, at, keys, value } = field;
      const key = fieldKey(index, where, at);
      if (isSecret(field)) return [{ key, name: fieldVariable(keys.slice(keys.findLastIndex((name) => SECRET_FIELD.test(name)))), value }];
      // Not a secret: the address a sign-in was recorded with, which a replay may want to change.
      return signsIn && where !== 'query' && EMAIL_FIELD.test(keys.at(-1) ?? '') ? [{ key, name: EMAIL, value, optional: true }] : [];
    });
  });
}

// One variable per (name, value): the same secret sent twice shares a variable, and a different
// value under a taken name gets NAME_2, NAME_3... so a replay never sends the wrong one.
function nameSecrets(headerSecrets: NamedValue[], fields: SecretField[]): { secrets: PlannedSecret[]; variables: Map<string, string> } {
  const values = new Map(headerSecrets.map(({ name, value }) => [name, { value, optional: false }]));
  const variables = new Map<string, string>();
  const hasOther = (variable: string, value: string): boolean => values.has(variable) && values.get(variable)?.value !== value;
  for (const { key, name, value, optional = false } of fields) {
    let variable = name;
    for (let suffix = 2; hasOther(variable, value); suffix += 1) variable = `${name}_${suffix}`;
    values.set(variable, { value, optional });
    variables.set(key, variable);
  }
  return { secrets: [...values].map(([name, { value, optional }]) => ({ name, value, optional })), variables };
}

const originOf = (step: Pick<Step, 'url'>): string => new URL(step.url).origin;
const isLeftOut = (step: Pick<Step, 'leftOut'>): boolean => Boolean(step.leftOut);

type ReplayedStep = Step & { lostCookies?: string[] };

// A left-out step sends nothing. It keeps its place and its number, and none of its URL, headers,
// body, cookies or response reaches the plan: no variable, no cookie jar and no link comes from it.
// The names of the cookies it set are kept apart as `lostCookies`: a replay never gets those cookies.
const withoutLeftOut = (steps: Step[]): ReplayedStep[] =>
  steps.map((step) => (isLeftOut(step)
    ? { ...step, url: `${originOf(step)}/`, headers: [], body: null, responseBody: null, setCookies: [], lostCookies: step.setCookies }
    : step));

// A step in words, for a comment or a message: the method and the path as recorded. Query values are
// not shown (one may be a secret), and the path segment `hiddenSegment` is shown as a placeholder.
function plainLabel(step: Step, hiddenSegment = -1): string {
  const url = new URL(step.url);
  const path = url.pathname.split('/').map((segment, index) => (index === hiddenSegment ? '{recorded value}' : segment)).join('/');
  const query = [...url.searchParams.keys()].map((name) => `${encodeURIComponent(name)}=…`).join('&');
  return `${step.method} ${path}${query === '' ? '' : `?${query}`}`;
}

const leftOutLine = (step: Step, index: number): string => `${index + 1}. Left out: ${plainLabel(step)} (${step.leftOut})`;

const cookieNames = (header: string): string[] => header.split(';').map((pair) => expected(pair.split('=')[0], 'the name of a cookie').trim()).filter(Boolean);
const sentCookies = (step: Step): string[] => step.headers.filter(({ name }) => COOKIE_HEADER.test(name)).flatMap(({ value }) => cookieNames(value));
// The first left-out step that set a cookie which a later step to its origin sends, and which no step
// that is sent had set by then. -1 when there is none. `steps` come from withoutLeftOut.
function lostCookieSetter(steps: ReplayedStep[]): number {
  const sameOrigin = (a: Step, b: Step): boolean => originOf(a) === originOf(b);
  return steps.findIndex((setter, at) => (setter.lostCookies ?? []).some((name) =>
    steps.some((step, index) => index > at && sameOrigin(step, setter) && sentCookies(step).includes(name)
      && !steps.slice(0, index).some((earlier) => sameOrigin(earlier, setter) && earlier.setCookies.includes(name)))));
}

type CookieMode = 'jar' | 'variable';

/**
 * How each origin's cookies are replayed, as a Map of origin -> 'jar' or 'variable':
 * - 'jar': a response set the session's cookies during the recording, so the script keeps what the server sets.
 * - 'variable': cookies were sent that the recording does not explain (it started after the sign-in), so
 *   the script reads them from QADADDY_COOKIE. Also when a cookie that responses set was already sent before
 *   the first response set it: the session is older than the recording.
 *   And when a step needs a cookie that only a left-out step set: a jar would never hold it.
 * A cookie no response ever sets (set by the page's own JavaScript) decides nothing, and is not replayed by a jar.
 */
function cookieModes(steps: ReplayedStep[]): Map<string, CookieMode> {
  const origins = [...new Set(steps.map(originOf))];
  return new Map(origins.flatMap((origin): [origin: string, mode: CookieMode][] => {
    const own = steps.filter((step) => originOf(step) === origin);
    if (lostCookieSetter(own) !== -1) return [[origin, 'variable']];
    const fromServer = new Set(own.flatMap((step) => step.setCookies));
    if (fromServer.size === 0) return own.some((step) => sentCookies(step).length > 0) ? [[origin, 'variable']] : [];
    const isOlder = own.some((step, index) => {
      const setBefore = new Set(own.slice(0, index).flatMap((earlier) => earlier.setCookies));
      return sentCookies(step).some((name) => fromServer.has(name) && !setBefore.has(name));
    });
    return [[origin, isOlder ? 'variable' : 'jar']];
  }));
}

// The addresses that are sent requests, in the order of their first one: BASE_URL, BASE_URL_2...
const baseOrigins = (steps: Step[]): string[] => [...new Set(steps.filter((step) => !isLeftOut(step)).map(originOf))];

/** A note for the panel when the script will need QADADDY_COOKIE, or '' when it will not. */
export function cookieNote(steps: Step[]): string {
  const sent = withoutLeftOut(steps);
  const modes = cookieModes(sent);
  const origins = baseOrigins(sent);
  const needed = origins.flatMap((origin, index) => (modes.get(origin) === 'variable' ? [origins.length === 1 ? COOKIE : `${numbered(COOKIE, index)} (for ${origin})`] : [])).join(' and ');
  if (needed === '') return '';
  // A sign-in that is a Server Action sets the cookie in a step the script cannot send.
  const setter = lostCookieSetter(sent);
  return setter === -1
    ? `No sign-in call was recorded before the session was used, so the script will need ${needed}. If you did sign in, the page navigated before Chrome delivered the request.`
    : `Step ${setter + 1}, which set a cookie, is left out of the script, so the script will need ${needed}. Copy a live session cookie from the browser.`;
}

const stepAt = (steps: Step[], index: number): Step => expected(steps[index], 'a step at this place');
const headerAt = (steps: Step[], { toStep, at }: { toStep: number; at: number }): NamedValue => expected(stepAt(steps, toStep).headers[at], 'a header at this place');

// Why each response is not printed, or null when it is. One can hold a session token: to a step that sends a
// password, or the first one to set a cookie. And when secrets are redacted, one that holds a value a later
// step sends in a secret header (a CSRF token, a bearer token), whether it is the linked response or repeats it.
function hiddenResponses(steps: Step[], fields: SecretField[], links: Link[], redact: boolean): (string | null)[] {
  // By its name: the value, which an answer gave, is often an id as random as a token.
  const isSecret = (link: Link): boolean => link.where === 'header' && isSecretHeader({ name: headerAt(steps, link).name, value: 'any' });
  const sent = new Set(redact ? links.filter(isSecret).map(({ value }) => value) : []);
  return steps.map((step, index) => {
    const inBody = new RegExp(`^${index}:(body|form):`);
    const sendsPassword = fields.some(({ key, name, optional }) => !optional && inBody.test(key) && PASSWORD_FIELD.test(name));
    const earlier = new Set(steps.slice(0, index).filter((other) => originOf(other) === originOf(step)).flatMap((other) => other.setCookies));
    if (sendsPassword || step.setCookies.some((name) => !earlier.has(name))) return HIDDEN_RESPONSE;
    return sent.size > 0 && leaves(parseJson(step.responseBody)).some(({ value }) => sent.has(String(value))) ? HIDDEN_SOURCE : null;
  });
}

export const numbered = (name: string, index: number): string => (index === 0 ? name : `${name}_${index + 1}`);

/**
 * The targets among `targets` (from correlate's `unlinked` or `blocked`) whose recorded value the script
 * sends as it is. A secret-named value is read from an environment variable, and a header is sent as
 * recorded only when it is kept and is not a secret.
 */
export function hardCoded<T extends Target>(targets: T[], steps: Step[], links: Link[]): T[] {
  const secretKeys = new Set(secretFields(steps, links).map(({ key }) => key));
  return targets.filter((target) => (target.where === 'header' ? isHardCodedHeader(headerAt(steps, target)) : !secretKeys.has(target.key)));
}

/**
 * Why the chain cannot be replayed, one entry per value: a step that is sent needs a value that only
 * the response of a left-out step returned. Each is correlate's `blocked` target plus `message`.
 * Empty when the script can run. The scripts stop before their first request when it is not.
 */
export function blockers(steps: Step[], links: Link[]): (Blocked & { message: string })[] {
  return hardCoded(correlate(steps).blocked, steps, links).map((target) => {
    const { toStep, fromStep, where, at } = target;
    const label = plainLabel(stepAt(steps, toStep), where === 'path' ? at : -1);
    return {
      ...target,
      message: `Step ${toStep + 1} (${label}) sends a value in its ${PLACES[where]} that only the response of step ${fromStep + 1} returned, and step ${fromStep + 1} is left out (${stepAt(steps, fromStep).leftOut}).`,
    };
  });
}

/** What to do about `blockers`, in one sentence. */
export function blockerAdvice(found: Pick<Blocked, 'toStep'>[]): string {
  const numbers = [...new Set(found.map(({ toStep }) => toStep + 1))];
  return `Remove step${numbers.length === 1 ? '' : 's'} ${numbers.join(', ')} in the panel to get a script that runs the rest.`;
}

// A JWT, after its scheme word if it has one ("Bearer ").
const JWT = /^([A-Za-z]+ +)?[\w-]+\.([\w-]+)\.[\w-]*$/;

// When the JWT in a header value expires, as 2026-12-15T17:30:00Z. null when it is not a JWT or does not say.
function tokenExpiry(value: string): string | null {
  const claims = JWT.exec(value)?.[2];
  if (claims === undefined) return null;
  try {
    const { exp }: { exp?: unknown } = JSON.parse(atob(claims.replace(/-/g, '+').replace(/_/g, '/')));
    return typeof exp === 'number' && exp > 0 ? new Date(exp * 1000).toISOString().replace(/\.\d+/, '') : null;
  } catch {
    return null; // no JSON after all, or a time no date can hold
  }
}

interface Token { name: string; value: string; variable: string }
interface SentSecret extends NamedValue { origin: string; header: string }
// Two names can give one variable (api-key and api.key), and are two headers all the same.
const tokenKey = (origin: string, header: string): string => `${origin} ${header.toLowerCase()}`;

/**
 * The variable of each unlinked secret header, per address, so that a token goes only where it was
 * recorded: QADADDY_AUTHORIZATION, and QADADDY_AUTHORIZATION_2 when BASE_URL_2 was sent another value. One value
 * sent to two addresses is one variable. The number is a higher one when a header has that name itself.
 * ponytail: it holds the first value recorded for the address. A token that rotates between steps and
 * that no recorded response returned is sent as that one value.
 */
function nameTokens(secretHeaders: SentSecret[], bases: PlannedBase[]): Map<string, Token> {
  const tokens = new Map<string, Token>();
  const headerNames = new Set(secretHeaders.map(({ name }) => name));
  const freeName = (name: string, index: number): string => {
    const variable = numbered(name, index);
    const isTaken = headerNames.has(variable) || [...tokens.values()].some((token) => token.variable === variable);
    return isTaken ? freeName(name, index + 1) : variable;
  };
  bases.forEach(({ origin }, index) => {
    for (const { name, value, header } of secretHeaders.filter((secret) => secret.origin === origin)) {
      if (tokens.has(tokenKey(origin, header))) continue;
      const taken = [...tokens.values()].filter((token) => token.name === name);
      const variable = taken.find((token) => token.value === value)?.variable ?? (taken.length === 0 ? name : freeName(name, index));
      tokens.set(tokenKey(origin, header), { name, value, variable });
    }
  });
  return tokens;
}

type HeaderLink = Extract<Link, { where: 'header' }>;

export function buildPlan(allSteps: Step[], allLinks: Link[], redact: boolean): Plan {
  const steps = withoutLeftOut(allSteps);
  const links = allLinks.filter(({ toStep, fromStep }) => !isLeftOut(stepAt(steps, toStep)) && !isLeftOut(stepAt(steps, fromStep)));
  const modes = cookieModes(steps);
  // A page whose API is on another address shows up only in the Origin header. It gets a variable too.
  const pageOrigins = steps.flatMap((step) => step.headers).filter(({ name, value }) => ORIGIN_HEADER.test(name) && HTTP_ORIGIN.test(value)).map(({ value }) => value);
  const bases = [...new Set([...baseOrigins(steps), ...pageOrigins])].map((origin, index): PlannedBase => ({
    name: numbered('BASE_URL', index),
    origin,
    jar: modes.get(origin) === 'jar' ? { name: numbered('JAR', index), file: index + 1 } : null,
    cookie: modes.get(origin) === 'variable' ? numbered(COOKIE, index) : null,
  }));
  const baseOf = (step: Step): PlannedBase => expected(bases.find(({ origin }) => origin === originOf(step)), 'the address of a step that is sent');
  const headerLink = (stepIndex: number, at: number): HeaderLink | undefined => links.find((link): link is HeaderLink => link.toStep === stepIndex && link.where === 'header' && link.at === at);
  // A linked header takes its value from an earlier response, so it needs no variable.
  const secretHeaders = steps.flatMap((step, stepIndex) =>
    step.headers.filter((header, at) => isSecretHeader(header) && !COOKIE_HEADER.test(header.name) && !headerLink(stepIndex, at))
      .map(({ name, value }): SentSecret => ({ origin: originOf(step), header: name, name: secretName(name), value })));
  const tokens = nameTokens(secretHeaders, bases);
  // A Cookie header is a secret of its own origin (QADADDY_COOKIE, QADADDY_COOKIE_2...), and of no variable at all when that origin has a jar.
  const headerVariable = (step: Step, name: string): string | undefined => (COOKIE_HEADER.test(name) ? baseOf(step).cookie ?? undefined : tokens.get(tokenKey(originOf(step), name))?.variable);
  const recordedSecrets = steps.flatMap((step, stepIndex) => step.headers.flatMap((header, at) => {
    const { name, value } = header;
    const variable = isSecretHeader(header) && !headerLink(stepIndex, at) ? headerVariable(step, name) : undefined;
    return variable ? [{ name: variable, header: name, value }] : [];
  }));
  const headerSecrets = recordedSecrets.filter(({ name }, index) => recordedSecrets.findIndex((other) => other.name === name) === index);
  const fields = secretFields(steps, links);
  const { secrets, variables } = nameSecrets(headerSecrets, fields);
  // One new key for each recorded one: a call that the page sent again has the same key again.
  const newValues = new Map([...new Set(steps.flatMap((step, stepIndex) => step.headers.filter((header, at) => ruleOf(header) === 'new' && !headerLink(stepIndex, at)).map(({ value }) => value)))]
    .map((value, index) => [value, { name: numbered(NEW_KEY, index), isQuoted: /^".*"$/.test(value) }]));
  const expiring = headerSecrets.flatMap(({ name, header, value }) => {
    const expires = tokenExpiry(value);
    return expires === null ? [] : [{ name, header, expires, example: `${JWT.exec(value)?.[1] ?? ''}<new token>` }];
  });

  const hidden = hiddenResponses(steps, fields, links, redact);
  const planned = steps.map((step, index): PlannedStep => {
    const stepLinks = links.filter((link) => link.toStep === index);
    if (isLeftOut(step)) return { name: stepName(step, index, []), leftOut: leftOutLine(stepAt(allSteps, index), index), hidden: null, url: [], headers: [], body: null };
    const secretAt: SecretAt = (where, at) => variables.get(fieldKey(index, where, at));
    const base = baseOf(step);
    const { cookie } = base;
    const recorded = step.headers.flatMap((header, at): PlannedHeader[] => {
      const { name, value } = header;
      if (COOKIE_HEADER.test(name)) return cookie ? [{ name, secret: cookie }] : [];
      // A linked header is sent whatever its name: the server gave the value out to get it back.
      const link = headerLink(index, at);
      if (link) return [{ name, ref: toRef(link), prefix: link.prefix }];
      // Origin follows the base URL it was recorded as, so it stays right when BASE_URL points elsewhere.
      if (ORIGIN_HEADER.test(name)) return [{ name, base: bases.find(({ origin }) => origin === value)?.name, value }];
      if (ACCEPT_HEADER.test(name) && !isWorthSending(value)) return [];
      const rule = ruleOf(header);
      if (rule === 'secret') return [{ name, secret: headerVariable(step, name) }];
      if (rule === 'new') return [{ name, newValue: newValues.get(value) }];
      return rule === 'recorded' ? [{ name, value }] : [];
    });
    const notSent = step.headers.flatMap((header, at) => {
      const rule = headerLink(index, at) ? 'recorded' : ruleOf(header);
      return typeof rule === 'object' ? [`The header ${header.name} is not sent: ${rule.notSent}.`] : [];
    });
    // QADADDY_COOKIE goes on every step to its origin: Chrome records some requests without their Cookie header.
    const lacksCookie = cookie !== null && !recorded.some(({ name }) => COOKIE_HEADER.test(name));
    return {
      name: stepName(step, index, stepLinks),
      method: step.method,
      status: step.status,
      base: base.name,
      jar: base.jar?.name ?? null,
      hidden: expected(hidden[index], 'a reason or null for each step'),
      url: urlParts(step, stepLinks, secretAt),
      headers: lacksCookie ? [...recorded, { name: 'Cookie', secret: cookie }] : recorded,
      notSent,
      body: planBody(step, stepLinks, secretAt),
    };
  });
  // A secret in a URL must be percent-encoded, and the URL must then stay out of error messages.
  const hasUrlSecret = planned.some((step) => step.url.some((part) => typeof part !== 'string' && part.secret !== undefined));
  // Every value put into a form-encoded body is percent-encoded, a linked one too: the replay's value may hold "+" or "&".
  const fillsForm = planned.some((step) => step.body?.encoded === true);
  const fillsQuery = planned.some((step) => step.url.some((part) => typeof part !== 'string' && part.encoded === true));
  const found = blockers(allSteps, allLinks);
  const blocked = found.length === 0 ? [] : [BLOCKED, ...found.map(({ message }) => message), blockerAdvice(found)];
  return { bases, secrets, variables, newValues: [...newValues.values()], expiring, steps: planned, sent: planned.filter((step): step is SentStep => !step.leftOut), blocked, hasUrlSecret, needsUrlencode: hasUrlSecret || fillsForm || fillsQuery };
}

export const stepRefs = (step: Pick<PlannedStep, 'url' | 'headers' | 'body'>): Ref[] =>
  [...step.url, ...step.headers.flatMap(({ ref }) => ref ?? []), ...(step.body?.parts ?? []), ...(step.body?.refs?.values() ?? [])].filter((part): part is Ref => typeof part !== 'string' && part.path !== undefined);

// The first lines of a script, without the comment sign.
export function intro(plan: Plan): string[] {
  const leftOut = plan.steps.length - plan.sent.length;
  return [
    `Generated by QADaddy: replays ${plan.sent.length} recorded request${plan.sent.length === 1 ? '' : 's'}.`,
    ...(leftOut > 0 ? [`${leftOut} more ${leftOut === 1 ? 'was' : 'were'} left out, because a script cannot replay ${leftOut === 1 ? 'it' : 'them'}. Each is named below, at its place in the chain.`] : []),
    'Values returned by earlier steps are passed to later steps instead of being hard-coded.',
  ];
}

// The variables that must be set to run a script.
export const requiredNames = (plan: Plan, redact: boolean): string[] => (redact ? plan.secrets.filter(({ optional }) => !optional).map(({ name }) => name) : []);

// The command that runs a script. `token` (an entry of plan.expiring) is shown as the one to replace. A test that `qadaddy run` wrote is
// under no name of RUN: it is made and started `again`.
export function runCommand(language: Output, plan: Plan, redact: boolean, token: ExpiringToken | null = null, { more = [], again }: CommandOptions = {}): string {
  const names = new Set([...requiredNames(plan, redact), ...more, ...(token ? [token.name] : [])]);
  const { program, file } = RUN[language];
  return `${[...names].map((name) => `${name}='${name === token?.name ? token.example : '...'}' `).join('')}${again ?? `${program} ${file}`}`;
}

export const runFile = (language: Output): string => RUN[language].file;

export const runIntro = (language: Output, again?: string): string => `${again === undefined ? `Save as ${RUN[language].file}${RUN[language].where ?? ''} and run` : 'Run it again'} with ${RUN[language].needs}:`;

/** How to run the script that the generator of `language` ('typescript', 'bash' or 'playwright') writes, or null when there is nothing to run. */
export function howToRun(language: Output, steps: Step[], links: Link[], { redact = true }: { redact?: boolean } = {}): HowToRun | null {
  if (steps.every(isLeftOut)) return null;
  return { file: RUN[language].file, intro: runIntro(language), command: runCommand(language, buildPlan(steps, links, redact), redact) };
}

// The comment beside a variable: when its recorded token expires.
export function expiryComment(name: string, plan: Plan, comment: string): string {
  const token = plan.expiring.find((candidate) => candidate.name === name);
  return token ? ` ${comment} The recorded token expires at ${token.expires}.` : '';
}

export const renewal = (language: Output, plan: Plan, redact: boolean, token: ExpiringToken, options?: CommandOptions): string => `Copy the ${token.header} header of a new request from the browser's Network tab and run:  ${runCommand(language, plan, redact, token, options)}`;

// Whatever JavaScript or bash takes for the end of a line would end the comment, and the rest of the text would be code.
export const inComment = (text: string): string => text.replace(/[\n\r\u2028\u2029]+/g, ' ');

// For a recording with nothing a script can send.
export const nothingToReplay = (plan: Plan, comment: string): string => `${[ALL_LEFT_OUT, ...plan.steps.map((step) => step.leftOut)].map((line) => `${comment} ${inComment(line ?? '')}`).join('\n')}\n`;

/** The name of the variable that holds the answer of the step at `index`. */
export const answerName = (plan: Plan, index: number): string => expected(plan.steps[index], 'a step for each linked value').name;

export const jsAccess = (path: JsonPath): string =>
  path.map((key) => (typeof key === 'number' ? `[${key}]` : JS_IDENTIFIER.test(key) ? `.${key}` : `[${JSON.stringify(key)}]`)).join('');

export function label(step: SentStep, plan: Plan): string {
  const path = step.url.map((part) => (typeof part === 'string' ? part : `{${part.secret ?? `${answerName(plan, part.step)}${jsAccess(part.path)}`}}`));
  return `${step.method} ${path.join('')}`;
}

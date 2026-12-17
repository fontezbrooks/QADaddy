// Pure: the plan of a script, made from steps + links (from correlate.ts), and what every generator says of it: how to run it, which
// variables it needs, and a step in words. The generators turn the plan into a language: codegen.js, bash.js and playwright.ts.
import { correlate, formFields, isIdLike, leaves, parseJson } from './correlate.ts';

export const SECRET_HEADER = /^(authorization|cookie|x-.*(token|key|secret|auth|csrf).*)$/i;
// ponytail: a query parameter, JSON body field or form field is a secret by its name alone. "tokenType" is
// caught too, and a secret under a plain name ("key", "pin") is not. Score the value if this bites.
export const SECRET_FIELD = /pass(word|wd|phrase|code)|pwd|secret|token|credential|(api|access|private)[-_]?key/i;
// Names a secret field must not take: bash sets PWD and OLDPWD itself, so they are never "not
// set", and the bash script keeps responses and the values read from them in R1, R1_DATA_ID...
// The script's own variables are out too: the cookie jar, the base URLs, the cookie and the address.
const TAKEN_VARIABLE = /^(PWD|OLDPWD|R\d+(_.*)?|JAR(_\d+|_DIR)?|(BASE_URL|COOKIE|EMAIL)(_\d+)?)$/;
// A step that sends one of these signs in: its address becomes EMAIL and its response is not printed.
export const PASSWORD_FIELD = /pass(word|wd|phrase|code)|pwd/i;
const EMAIL_FIELD = /^e-?mail(_?address)?$/i;
const COOKIE_HEADER = /^cookie$/i;
const ORIGIN_HEADER = /^origin$/i;
const HIDDEN_RESPONSE = 'it can hold a session token';
const HIDDEN_SOURCE = 'a later step sends a value from it in a secret header';
const KEPT_HEADER = /^(content-type|x-.+)$/i; // browser noise (user-agent, sec-*, referer...) is dropped
export const PLAIN_SEGMENT = /^[A-Za-z0-9_.~-]*$/;
const HTTP_ORIGIN = /^https?:\/\//i;
export const JS_IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** True for a header the script sends exactly as recorded: kept, and not read from an environment variable. */
export const isHardCodedHeader = (name) => KEPT_HEADER.test(name) && !SECRET_HEADER.test(name);

/** The lowest Node that runs a .mts file without a flag. Node 23 does so from 23.6: https://nodejs.org/api/typescript.html */
export const LOWEST_NODE = '22.18';
// .mts, not .ts: Node then reads the script as a module whatever package.json is nearby.
export const RUN = {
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
const PLACES = { path: 'URL path', query: 'query string', body: 'body', form: 'body', header: 'headers' };

// ---------- plan: the language-neutral shape every generator renders ----------

export const pathKey = (path) => JSON.stringify(path);

// A ref is "the value at `path` in the response of step `step`".
function toRef(link) {
  const inBody = link.where === 'body';
  return {
    step: link.fromStep,
    path: link.fromPath,
    cast: inBody && link.toType !== link.fromType ? link.toType : null,
    asNumber: inBody && link.toType === 'number',
  };
}

function mergeStrings(parts) {
  return parts.reduce((merged, part) => {
    const last = merged.at(-1);
    return typeof part === 'string' && typeof last === 'string' ? [...merged.slice(0, -1), last + part] : [...merged, part];
  }, []);
}

const joinParts = (groups, separator) => groups.flatMap((group, index) => (index === 0 ? group : [separator, ...group]));

// The URL after the origin as a list of literal strings, refs and secrets ({ secret: variable name }).
function urlParts(step, stepLinks, secretAt) {
  const url = new URL(step.url);
  const refAt = (where, at) => {
    const link = stepLinks.find((candidate) => candidate.where === where && candidate.at === at);
    if (!link) return null;
    // A plain id is put into a path as it is. One with "/" or ":" in it is percent-encoded, as it was recorded.
    return where === 'path' && !PLAIN_SEGMENT.test(link.value) ? { ...toRef(link), encoded: true } : toRef(link);
  };
  const segments = url.pathname.split('/').map((segment, index) => [refAt('path', index) ?? segment]);
  const params = [...url.searchParams].map(([name, value], index) => [
    `${encodeURIComponent(name)}=`,
    // A linked value is percent-encoded like a secret: the value a replay gets back may hold "&" or "+".
    (refAt('query', index) && { ...refAt('query', index), encoded: true }) ?? (secretAt('query', index) ? { secret: secretAt('query', index) } : encodeURIComponent(value)),
  ]);
  return mergeStrings([...joinParts(segments, '/'), ...(params.length > 0 ? ['?', ...joinParts(params, '&')] : [])]);
}

export function planBody(step, stepLinks, secretAt) {
  if (step.body === null || step.body === '') return null;
  const json = parseJson(step.body);
  if (json === null || typeof json !== 'object') return planForm(step, stepLinks, secretAt);
  const refs = new Map(stepLinks.filter((link) => link.where === 'body').map((link) => [pathKey(link.at), toRef(link)]));
  const secrets = new Map(leaves(json).flatMap(({ path }) => (secretAt('body', path) ? [[pathKey(path), secretAt('body', path)]] : [])));
  return { json, refs, secrets };
}

// A form or multipart body as literal text, refs and secrets. Text that is not replaced stays as recorded.
function planForm(step, stepLinks, secretAt) {
  const form = formFields(step);
  const replaced = (form?.fields ?? []).flatMap(({ start, end }, at) => {
    const link = stepLinks.find((candidate) => candidate.where === 'form' && candidate.at === at);
    const value = link ? toRef(link) : secretAt('form', at) ? { secret: secretAt('form', at) } : null;
    return value === null ? [] : [{ start, end, value }];
  });
  if (replaced.length === 0) return { raw: step.body };
  const parts = replaced.flatMap(({ start, value }, index) => [step.body.slice(index === 0 ? 0 : replaced[index - 1].end, start), value]);
  return { parts: mergeStrings([...parts, step.body.slice(replaced.at(-1).end)]), encoded: form.encoded };
}

function stepName(step, index, stepLinks) {
  const linked = new Set(stepLinks.filter((link) => link.where === 'path').map((link) => link.at));
  const segments = new URL(step.url).pathname.split('/');
  const word = segments.findLast((segment, at) => segment !== '' && !linked.has(at) && !isIdLike(segment)) ?? '';
  const camel = word.replace(/[^A-Za-z0-9]+(.)?/g, (_, next) => (next ? next.toUpperCase() : '')).replace(/^[^A-Za-z]+/, '');
  return camel === '' ? `step${index + 1}` : `${camel[0].toLowerCase()}${camel.slice(1)}${index + 1}`;
}

const secretName = (header) => header.toUpperCase().replace(/[^A-Z0-9]+/g, '_');

// ["user", "apiKey"] -> USER_API_KEY. Always a name both bash and TypeScript accept.
export function fieldVariable(keys) {
  const name = secretName(keys.join('_').replace(/([a-z0-9])([A-Z])/g, '$1_$2')).replace(/^_+|_+$/g, '');
  return /^[A-Z]/.test(name) && !TAKEN_VARIABLE.test(name) ? name : `SECRET_${name}`;
}

export const fieldKey = (stepIndex, where, at) => `${stepIndex}:${where}:${pathKey(at)}`;

/** Every value in the query, the JSON body and the form of a step, with the names it stands under: the form field user[password] has two. */
export const requestFields = (step) => [
  ...[...new URL(step.url).searchParams].map(([name, value], at) => ({ where: 'query', at, keys: [name], value })),
  ...leaves(parseJson(step.body)).map(({ value, path }) => ({ where: 'body', at: path, keys: path.filter((key) => typeof key === 'string'), value })),
  ...(formFields(step)?.fields ?? []).map(({ name, value }, at) => ({ where: 'form', at, keys: name.split(/[[\]]+/).filter(Boolean), value })),
];

/**
 * The query parameters, JSON body fields and form fields that hold a secret: a non-empty string
 * under a secret-looking name. A linked value is never one, because it comes from an earlier response.
 * `name` is built from the nearest secret-looking key outwards: { tokens: { access } } -> TOKENS_ACCESS,
 * and the form field user[password] -> PASSWORD.
 * In the body of a step that sends a password, the address (email) is listed too, as `optional`:
 * it is not hidden, it is a variable whose default is the recorded address.
 */
export function secretFields(steps, links) {
  return steps.flatMap((step, index) => {
    const isLinked = (where, at) => links.some((link) => link.toStep === index && link.where === where && pathKey(link.at) === pathKey(at));
    const usable = requestFields(step).filter(({ where, at, value }) => typeof value === 'string' && value !== '' && !isLinked(where, at));
    const isSecret = ({ keys }) => keys.some((key) => SECRET_FIELD.test(key));
    const signsIn = usable.some((field) => field.where !== 'query' && isSecret(field) && field.keys.some((key) => PASSWORD_FIELD.test(key)));
    return usable.flatMap((field) => {
      const { where, at, keys, value } = field;
      const key = fieldKey(index, where, at);
      if (isSecret(field)) return [{ key, name: fieldVariable(keys.slice(keys.findLastIndex((name) => SECRET_FIELD.test(name)))), value }];
      // Not a secret: the address a sign-in was recorded with, which a replay may want to change.
      return signsIn && where !== 'query' && EMAIL_FIELD.test(keys.at(-1) ?? '') ? [{ key, name: 'EMAIL', value, optional: true }] : [];
    });
  });
}

// One variable per (name, value): the same secret sent twice shares a variable, and a different
// value under a taken name gets NAME_2, NAME_3... so a replay never sends the wrong one.
function nameSecrets(headerSecrets, fields) {
  const values = new Map(headerSecrets.map(({ name, value }) => [name, { value, optional: false }]));
  const variables = new Map();
  for (const { key, name, value, optional = false } of fields) {
    let variable = name;
    for (let suffix = 2; values.has(variable) && values.get(variable).value !== value; suffix += 1) variable = `${name}_${suffix}`;
    values.set(variable, { value, optional });
    variables.set(key, variable);
  }
  return { secrets: [...values].map(([name, { value, optional }]) => ({ name, value, optional })), variables };
}

const originOf = (step) => new URL(step.url).origin;
const isLeftOut = (step) => Boolean(step.leftOut);

// A left-out step sends nothing. It keeps its place and its number, and none of its URL, headers,
// body, cookies or response reaches the plan: no variable, no cookie jar and no link comes from it.
// The names of the cookies it set are kept apart as `lostCookies`: a replay never gets those cookies.
const withoutLeftOut = (steps) =>
  steps.map((step) => (isLeftOut(step)
    ? { ...step, url: `${originOf(step)}/`, headers: [], body: null, responseBody: null, setCookies: [], lostCookies: step.setCookies ?? [] }
    : step));

// A step in words, for a comment or a message: the method and the path as recorded. Query values are
// not shown (one may be a secret), and the path segment `hiddenSegment` is shown as a placeholder.
function plainLabel(step, hiddenSegment = -1) {
  const url = new URL(step.url);
  const path = url.pathname.split('/').map((segment, index) => (index === hiddenSegment ? '{recorded value}' : segment)).join('/');
  const query = [...url.searchParams.keys()].map((name) => `${encodeURIComponent(name)}=…`).join('&');
  return `${step.method} ${path}${query === '' ? '' : `?${query}`}`;
}

const leftOutLine = (step, index) => `${index + 1}. Left out: ${plainLabel(step)} (${step.leftOut})`;

const cookieNames = (header) => header.split(';').map((pair) => pair.split('=')[0].trim()).filter(Boolean);
const sentCookies = (step) => step.headers.filter(({ name }) => COOKIE_HEADER.test(name)).flatMap(({ value }) => cookieNames(value));
// The first left-out step that set a cookie which a later step to its origin sends, and which no step
// that is sent had set by then. -1 when there is none. `steps` come from withoutLeftOut.
function lostCookieSetter(steps) {
  const sameOrigin = (a, b) => originOf(a) === originOf(b);
  return steps.findIndex((setter, at) => (setter.lostCookies ?? []).some((name) =>
    steps.some((step, index) => index > at && sameOrigin(step, setter) && sentCookies(step).includes(name)
      && !steps.slice(0, index).some((earlier) => sameOrigin(earlier, setter) && (earlier.setCookies ?? []).includes(name)))));
}

/**
 * How each origin's cookies are replayed, as a Map of origin -> 'jar' or 'variable':
 * - 'jar': a response set the session's cookies during the recording, so the script keeps what the server sets.
 * - 'variable': cookies were sent that the recording does not explain (it started after the sign-in), so
 *   the script reads them from COOKIE. Also when a cookie that responses set was already sent before
 *   the first response set it: the session is older than the recording.
 *   And when a step needs a cookie that only a left-out step set: a jar would never hold it.
 * A cookie no response ever sets (set by the page's own JavaScript) decides nothing, and is not replayed by a jar.
 */
function cookieModes(steps) {
  const origins = [...new Set(steps.map(originOf))];
  return new Map(origins.flatMap((origin) => {
    const own = steps.filter((step) => originOf(step) === origin);
    if (lostCookieSetter(own) !== -1) return [[origin, 'variable']];
    const fromServer = new Set(own.flatMap((step) => step.setCookies ?? []));
    if (fromServer.size === 0) return own.some((step) => sentCookies(step).length > 0) ? [[origin, 'variable']] : [];
    const isOlder = own.some((step, index) => {
      const setBefore = new Set(own.slice(0, index).flatMap((earlier) => earlier.setCookies ?? []));
      return sentCookies(step).some((name) => fromServer.has(name) && !setBefore.has(name));
    });
    return [[origin, isOlder ? 'variable' : 'jar']];
  }));
}

// The addresses that are sent requests, in the order of their first one: BASE_URL, BASE_URL_2...
const baseOrigins = (steps) => [...new Set(steps.filter((step) => !isLeftOut(step)).map(originOf))];

/** A note for the panel when the script will need COOKIE, or '' when it will not. */
export function cookieNote(steps) {
  const sent = withoutLeftOut(steps);
  const modes = cookieModes(sent);
  const origins = baseOrigins(sent);
  const needed = origins.flatMap((origin, index) => (modes.get(origin) === 'variable' ? [origins.length === 1 ? 'COOKIE' : `${numbered('COOKIE', index)} (for ${origin})`] : [])).join(' and ');
  if (needed === '') return '';
  // A sign-in that is a Server Action sets the cookie in a step the script cannot send.
  const setter = lostCookieSetter(sent);
  return setter === -1
    ? `No sign-in call was recorded before the session was used, so the script will need ${needed}. If you did sign in, the page navigated before Chrome delivered the request.`
    : `Step ${setter + 1}, which set a cookie, is left out of the script, so the script will need ${needed}. Copy a live session cookie from the browser.`;
}

// Why each response is not printed, or null when it is. One can hold a session token: to a step that sends a
// password, or the first one to set a cookie. And when secrets are redacted, one that holds a value a later
// step sends in a secret header (a CSRF token, a bearer token), whether it is the linked response or repeats it.
function hiddenResponses(steps, fields, links, redact) {
  const isSecret = (link) => link.where === 'header' && SECRET_HEADER.test(steps[link.toStep].headers[link.at].name);
  const sent = new Set(redact ? links.filter(isSecret).map(({ value }) => value) : []);
  return steps.map((step, index) => {
    const inBody = new RegExp(`^${index}:(body|form):`);
    const sendsPassword = fields.some(({ key, name, optional }) => !optional && inBody.test(key) && PASSWORD_FIELD.test(name));
    const earlier = new Set(steps.slice(0, index).filter((other) => originOf(other) === originOf(step)).flatMap((other) => other.setCookies ?? []));
    if (sendsPassword || (step.setCookies ?? []).some((name) => !earlier.has(name))) return HIDDEN_RESPONSE;
    return sent.size > 0 && leaves(parseJson(step.responseBody)).some(({ value }) => sent.has(String(value))) ? HIDDEN_SOURCE : null;
  });
}

export const numbered = (name, index) => (index === 0 ? name : `${name}_${index + 1}`);

/**
 * The targets among `targets` (from correlate's `unlinked` or `blocked`) whose recorded value the script
 * sends as it is. A secret-named value is read from an environment variable, and a header is sent as
 * recorded only when it is kept and is not a secret.
 */
export function hardCoded(targets, steps, links) {
  const secretKeys = new Set(secretFields(steps, links).map(({ key }) => key));
  return targets.filter((target) => (target.where === 'header' ? isHardCodedHeader(steps[target.toStep].headers[target.at].name) : !secretKeys.has(target.key)));
}

/**
 * Why the chain cannot be replayed, one entry per value: a step that is sent needs a value that only
 * the response of a left-out step returned. Each is correlate's `blocked` target plus `message`.
 * Empty when the script can run. The scripts stop before their first request when it is not.
 */
export function blockers(steps, links) {
  return hardCoded(correlate(steps).blocked, steps, links).map((target) => {
    const { toStep, fromStep, where, at } = target;
    const label = plainLabel(steps[toStep], where === 'path' ? at : -1);
    return {
      ...target,
      message: `Step ${toStep + 1} (${label}) sends a value in its ${PLACES[where]} that only the response of step ${fromStep + 1} returned, and step ${fromStep + 1} is left out (${steps[fromStep].leftOut}).`,
    };
  });
}

/** What to do about `blockers`, in one sentence. */
export function blockerAdvice(found) {
  const numbers = [...new Set(found.map(({ toStep }) => toStep + 1))];
  return `Remove step${numbers.length === 1 ? '' : 's'} ${numbers.join(', ')} in the panel to get a script that runs the rest.`;
}

// A JWT, after its scheme word if it has one ("Bearer ").
const JWT = /^([A-Za-z]+ +)?[\w-]+\.([\w-]+)\.[\w-]*$/;

// When the JWT in a header value expires, as 2026-12-15T17:30:00Z. null when it is not a JWT or does not say.
function tokenExpiry(value) {
  try {
    const { exp } = JSON.parse(atob(JWT.exec(value)[2].replace(/-/g, '+').replace(/_/g, '/')));
    return typeof exp === 'number' && exp > 0 ? new Date(exp * 1000).toISOString().replace(/\.\d+/, '') : null;
  } catch {
    return null; // not a JWT, or a time no date can hold
  }
}

const tokenKey = (origin, name) => `${origin} ${name}`;

/**
 * The variable of each unlinked secret header, per address, so that a token goes only where it was
 * recorded: AUTHORIZATION, and AUTHORIZATION_2 when BASE_URL_2 was sent another value. One value
 * sent to two addresses is one variable. The number is a higher one when a header has that name itself.
 * ponytail: it holds the first value recorded for the address. A token that rotates between steps and
 * that no recorded response returned is sent as that one value.
 */
function nameTokens(secretHeaders, bases) {
  const tokens = new Map();
  const headerNames = new Set(secretHeaders.map(({ name }) => name));
  const freeName = (name, index) => {
    const variable = numbered(name, index);
    const isTaken = headerNames.has(variable) || [...tokens.values()].some((token) => token.variable === variable);
    return isTaken ? freeName(name, index + 1) : variable;
  };
  bases.forEach(({ origin }, index) => {
    for (const { name, value } of secretHeaders.filter((header) => header.origin === origin)) {
      if (tokens.has(tokenKey(origin, name))) continue;
      const taken = [...tokens.values()].filter((token) => token.name === name);
      const variable = taken.find((token) => token.value === value)?.variable ?? (taken.length === 0 ? name : freeName(name, index));
      tokens.set(tokenKey(origin, name), { name, value, variable });
    }
  });
  return tokens;
}

export function buildPlan(allSteps, allLinks, redact) {
  const steps = withoutLeftOut(allSteps);
  const links = allLinks.filter(({ toStep, fromStep }) => !isLeftOut(steps[toStep]) && !isLeftOut(steps[fromStep]));
  const modes = cookieModes(steps);
  // A page whose API is on another address shows up only in the Origin header. It gets a variable too.
  const pageOrigins = steps.flatMap((step) => step.headers).filter(({ name, value }) => ORIGIN_HEADER.test(name) && HTTP_ORIGIN.test(value)).map(({ value }) => value);
  const bases = [...new Set([...baseOrigins(steps), ...pageOrigins])].map((origin, index) => ({
    name: numbered('BASE_URL', index),
    origin,
    jar: modes.get(origin) === 'jar' ? { name: numbered('JAR', index), file: index + 1 } : null,
    cookie: modes.get(origin) === 'variable' ? numbered('COOKIE', index) : null,
  }));
  const baseOf = (step) => bases.find(({ origin }) => origin === originOf(step));
  const headerLink = (stepIndex, at) => links.find((link) => link.toStep === stepIndex && link.where === 'header' && link.at === at);
  // A linked header takes its value from an earlier response, so it needs no variable.
  const secretHeaders = steps.flatMap((step, stepIndex) =>
    step.headers.filter(({ name }, at) => SECRET_HEADER.test(name) && !COOKIE_HEADER.test(name) && !headerLink(stepIndex, at))
      .map(({ name, value }) => ({ origin: originOf(step), name: secretName(name), value })));
  const tokens = nameTokens(secretHeaders, bases);
  // A Cookie header is a secret of its own origin (COOKIE, COOKIE_2...), and of no variable at all when that origin has a jar.
  const headerVariable = (step, name) => (COOKIE_HEADER.test(name) ? baseOf(step).cookie : tokens.get(tokenKey(originOf(step), secretName(name)))?.variable);
  const recordedSecrets = steps.flatMap((step, stepIndex) =>
    step.headers.filter(({ name }, at) => SECRET_HEADER.test(name) && headerVariable(step, name) && !headerLink(stepIndex, at))
      .map(({ name, value }) => ({ name: headerVariable(step, name), header: name, value })));
  const headerSecrets = recordedSecrets.filter(({ name }, index) => recordedSecrets.findIndex((other) => other.name === name) === index);
  const fields = secretFields(steps, links);
  const { secrets, variables } = nameSecrets(headerSecrets, fields);
  const expiring = headerSecrets.flatMap(({ name, header, value }) => {
    const expires = tokenExpiry(value);
    return expires === null ? [] : [{ name, header, expires, example: `${JWT.exec(value)[1] ?? ''}<new token>` }];
  });

  const hidden = hiddenResponses(steps, fields, links, redact);
  const planned = steps.map((step, index) => {
    const stepLinks = links.filter((link) => link.toStep === index);
    if (isLeftOut(step)) return { name: stepName(step, index, []), leftOut: leftOutLine(allSteps[index], index), hidden: null, url: [], headers: [], body: null };
    const secretAt = (where, at) => variables.get(fieldKey(index, where, at));
    const base = baseOf(step);
    const recorded = step.headers.flatMap(({ name, value }, at) => {
      if (COOKIE_HEADER.test(name)) return base.cookie ? [{ name, secret: base.cookie }] : [];
      // A linked header is sent whatever its name: the server gave the value out to get it back.
      const link = headerLink(index, at);
      if (link) return [{ name, ref: toRef(link), prefix: link.prefix }];
      // Origin follows the base URL it was recorded as, so it stays right when BASE_URL points elsewhere.
      if (ORIGIN_HEADER.test(name)) return [{ name, base: bases.find(({ origin }) => origin === value)?.name, value }];
      if (SECRET_HEADER.test(name)) return [{ name, secret: headerVariable(step, name) }];
      return KEPT_HEADER.test(name) ? [{ name, value }] : [];
    });
    // COOKIE goes on every step to its origin: Chrome records some requests without their Cookie header.
    const lacksCookie = base.cookie !== null && !recorded.some(({ name }) => COOKIE_HEADER.test(name));
    return {
      name: stepName(step, index, stepLinks),
      method: step.method,
      status: step.status,
      base: base.name,
      jar: base.jar?.name ?? null,
      hidden: hidden[index],
      url: urlParts(step, stepLinks, secretAt),
      headers: lacksCookie ? [...recorded, { name: 'Cookie', secret: base.cookie }] : recorded,
      body: planBody(step, stepLinks, secretAt),
    };
  });
  // A secret in a URL must be percent-encoded, and the URL must then stay out of error messages.
  const hasUrlSecret = planned.some((step) => step.url.some((part) => part.secret !== undefined));
  // Every value put into a form-encoded body is percent-encoded, a linked one too: the replay's value may hold "+" or "&".
  const fillsForm = planned.some((step) => step.body?.encoded === true);
  const fillsQuery = planned.some((step) => step.url.some((part) => part.encoded === true));
  const found = blockers(allSteps, allLinks);
  const blocked = found.length === 0 ? [] : [BLOCKED, ...found.map(({ message }) => message), blockerAdvice(found)];
  return { bases, secrets, variables, expiring, steps: planned, sent: planned.filter((step) => !step.leftOut), blocked, hasUrlSecret, needsUrlencode: hasUrlSecret || fillsForm || fillsQuery };
}

export const stepRefs = (step) =>
  [...step.url, ...step.headers.flatMap(({ ref }) => ref ?? []), ...(step.body?.parts ?? []), ...(step.body?.refs?.values() ?? [])].filter((part) => part.path !== undefined);

// The first lines of a script, without the comment sign.
export function intro(plan) {
  const leftOut = plan.steps.length - plan.sent.length;
  return [
    `Generated by QADaddy: replays ${plan.sent.length} recorded request${plan.sent.length === 1 ? '' : 's'}.`,
    ...(leftOut > 0 ? [`${leftOut} more ${leftOut === 1 ? 'was' : 'were'} left out, because a script cannot replay ${leftOut === 1 ? 'it' : 'them'}. Each is named below, at its place in the chain.`] : []),
    'Values returned by earlier steps are passed to later steps instead of being hard-coded.',
  ];
}

// The variables that must be set to run a script.
export const requiredNames = (plan, redact) => (redact ? plan.secrets.filter(({ optional }) => !optional).map(({ name }) => name) : []);

// The command that runs a script. `token` (an entry of plan.expiring) is shown as the one to replace, `more` are variables that only some outputs read.
export function runCommand(language, plan, redact, token = null, more = []) {
  const names = new Set([...requiredNames(plan, redact), ...more, ...(token ? [token.name] : [])]);
  const { program, file } = RUN[language];
  return `${[...names].map((name) => `${name}='${name === token?.name ? token.example : '...'}' `).join('')}${program} ${file}`;
}

export const runFile = (language) => RUN[language].file;

export const runIntro = (language) => `Save as ${RUN[language].file}${RUN[language].where ?? ''} and run with ${RUN[language].needs}:`;

/** How to run the script that the generator of `language` ('typescript', 'bash' or 'playwright') writes, or null when there is nothing to run. */
export function howToRun(language, steps, links, { redact = true } = {}) {
  if (steps.every(isLeftOut)) return null;
  return { file: RUN[language].file, intro: runIntro(language), command: runCommand(language, buildPlan(steps, links, redact), redact) };
}

// The comment beside a variable: when its recorded token expires.
export function expiryComment(name, plan, comment) {
  const token = plan.expiring.find((candidate) => candidate.name === name);
  return token ? ` ${comment} The recorded token expires at ${token.expires}.` : '';
}

export const renewal = (language, plan, redact, token) => `Copy the ${token.header} header of a new request from the browser's Network tab and run:  ${runCommand(language, plan, redact, token)}`;

// For a recording with nothing a script can send.
export const nothingToReplay = (plan, comment) => `${[ALL_LEFT_OUT, ...plan.steps.map((step) => step.leftOut)].map((line) => `${comment} ${line}`).join('\n')}\n`;

export const jsAccess = (path) =>
  path.map((key) => (typeof key === 'number' ? `[${key}]` : JS_IDENTIFIER.test(key) ? `.${key}` : `[${JSON.stringify(key)}]`)).join('');

export function label(step, plan) {
  const path = step.url.map((part) => (typeof part === 'string' ? part : `{${part.secret ?? `${plan.steps[part.step].name}${jsAccess(part.path)}`}}`));
  return `${step.method} ${path.join('')}`;
}

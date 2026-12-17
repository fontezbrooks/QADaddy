// Pure: which calls of a recording must be refused when something is missing, and how each is sent: without sign-in,
// without the CSRF token, or as another user. refusal-test.js writes the test from this.
// A refusal that comes for another reason proves nothing, so a call that cannot be sent with one thing wrong only is
// left out, and `notes` says why.
import { isGraphql, isRead } from './browser-test.ts';
import { PASSWORD_FIELD, SECRET_FIELD, fieldKey, requestFields } from './codegen.ts';
import { SCHEME, formFields, isIdLike, leaves, parseJson, safeDecode } from './correlate.ts';

// `mark` is what a failure prints and "Calls not to check" takes.
export const KINDS = [
  { id: 'noSignIn', mark: 'no sign-in' },
  { id: 'noToken', mark: 'no CSRF token' },
  { id: 'otherUser', mark: 'other user' },
];
const [NO_SIGN_IN, NO_TOKEN, OTHER_USER] = KINDS;
export const DEFAULT_STATUSES = { noSignIn: [401, 403], noToken: [403, 419], otherUser: [403, 404] };

// ---------- the choices of the person ----------

// What a site answers when the call was wrong in another way, too early, or when it broke.
const PROVES_NOTHING = [400, 408, 422, 429];
const canRefuse = (status) => Number.isInteger(status) && status >= 300 && status < 500 && !PROVES_NOTHING.includes(status);

/** "401, 404" as { statuses, invalid }. `invalid` are the words that are no status of a refusal. */
export function parseStatuses(text) {
  const words = text.split(/[\s,]+/).filter(Boolean);
  return { statuses: [...new Set(words.map(Number).filter(canRefuse))], invalid: words.filter((word) => !canRefuse(Number(word))) };
}

/**
 * No choice made: `statuses` holds only the kinds whose statuses differ from the default.
 * @type {import('./types.ts').Choices}
 */
export const NO_CHOICES = { statuses: {}, openCalls: [] };

/** The choices in a saved file. What is no choice is left out. */
export function readChoices(field) {
  const openCalls = Array.isArray(field?.openCalls) ? field.openCalls.filter((call) => typeof call === 'string') : [];
  const statuses = KINDS.flatMap(({ id }) => {
    const list = field?.statuses?.[id];
    const usable = Array.isArray(list) ? list.filter(canRefuse) : [];
    return usable.length === 0 ? [] : [[id, usable]];
  });
  return { statuses: Object.fromEntries(statuses), openCalls };
}

export const hasChoices = ({ statuses, openCalls }) => openCalls.length > 0 || Object.keys(statuses).length > 0;

const plain = (call) => call.replace(/\s+/g, ' ').trim();

// ---------- what a request holds ----------

const CSRF = /csrf|xsrf/i;
const COOKIE = /^cookie$/i;
// An address, or the name of a field, with which somebody can be signed in without a password.
const SIGNS_IN = /(log|sign)[-_]?(in|on)|auth|sso|saml|callback|session|token|verif|activat|magic|invit/i;
const CODE_FIELD = /code|otp|pin|ticket|nonce|sess|sid$|hash|sig|^t$/i;
const SIGN_OUT = /(log|sign)[-_]?(out|off)\b/i;
// A header that can say who is calling.
const IDENTITY = /auth|key|token|session|secret|jwt|credential/i;
const ACCOUNT_FIELD = /^(e-?mail(_?address)?|user(_?(name|id|email))?|login(_?(id|name|email))?|identifier|account(_?name)?|phone(_?number)?)$/i;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const DIGITS = /^\d+$/;
const isIdName = (name) => /(^|[_-])(id|uuid|guid|gid)s?$/i.test(name) || /[a-z](Id|ID|Uuid|UUID|Guid)s?$/.test(name);
const lastName = (path) => String(path.findLast((key) => typeof key === 'string') ?? '');
const isSecretName = (name) => SECRET_FIELD.test(name) || CSRF.test(name);

const segmentsOf = (step) => new URL(step.url).pathname.split('/');
const isGiven = (value) => value !== '' && value !== null && typeof value !== 'boolean';

/** Every value that a step sends, as text: to tell what was known before an answer gave it. */
const sentValues = (step) => [
  ...segmentsOf(step).map(safeDecode),
  ...requestFields(step).map(({ value }) => String(value)),
  ...step.headers.flatMap(({ value }) => [value, SCHEME.exec(value)?.[2] ?? value]),
];

// The places of the writes in a batch of GraphQL. Any other write is one as a whole: [null].
function writePlaces(step) {
  const body = parseJson(step.body);
  if (!Array.isArray(body) || !isGraphql(step)) return [null];
  return body.flatMap((operation, place) => (isRead({ ...step, body: JSON.stringify(operation) }) ? [] : [place]));
}
const isAt = (place, path) => place === null || path[0] === place;

const operationNames = (step) => [parseJson(step.body) ?? []].flat().map((operation) => operation?.operationName).filter((name) => typeof name === 'string');

/** A call in words that stay the same in the next recording: GET /api/rooms/*, and the operation of GraphQL. */
function callName(step, linked) {
  const path = segmentsOf(step).map((segment, at) => (linked.has(at) || isIdLike(safeDecode(segment)) || DIGITS.test(segment) ? '*' : segment.replaceAll(',', '%2C'))).join('/');
  return [step.method, path, ...operationNames(step)].join(' ');
}

// ---------- what surely holds no secret ----------

// Only what is known to be harmless counts as such. What cannot be read, or is not known, can be a secret: a call is then tested, which at worst
// is a false alarm. The other way round a hole would stay unseen.

// What a browser adds by itself. Cookies are looked at on their own.
const BROWSER_HEADER = /^(:.*|accept(-.*)?|cache-control|connection|content-(length|type)|cookie|dnt|host|if-(modified-since|none-match)|origin|pragma|priority|referer|sec-.*|te|upgrade-insecure-requests|user-agent)$/i;
// The network adds it, and the Cookie with it. Chrome records some requests without both, and then nobody knows whether there was a cookie.
const FROM_NETWORK = /^accept-encoding$/i;

// One or two words, or a number below 1000. A code, an address for mail, a sentence or JSON is none of these.
const isPlain = (value) => value === null || value === undefined || typeof value === 'boolean' || /^(\d{1,3}|[a-z]{1,20}([-_][a-z]{1,20})?)$/i.test(String(value));
const isPlainPart = (segment) => /^([a-z._-]*|v\d{1,3})$/i.test(segment);
const isPlainName = (name) => !isIdLike(name) && !isSecretName(name) && !IDENTITY.test(name) && !CODE_FIELD.test(name);

// Where a field holds the text of a GraphQL operation: in the body, in a part of a batch, or in the address.
const isTextField = ({ where, at, keys }) => keys.length === 1 && keys[0] === 'query' && (where !== 'body' || at.length === 1 || (at.length === 2 && typeof at[0] === 'number'));
const graphqlTexts = (step) => requestFields(step).filter(isTextField).map(({ value }) => String(value));

/** True for a GraphQL query in which every argument is a variable. A text, a number or a word in it can be a secret, and so can what is no query. */
function isPlainQuery(text) {
  const outside = text.replace(/\([^()]*\)/g, ' ');
  const inside = (text.match(/\([^()]*\)/g) ?? []).map((list) => list.slice(1, -1));
  const rest = inside.map((list) => list.replace(/\$\w+\s*:\s*\[*[a-z_]\w*[\]!]*/gi, '').replace(/\b\w+\s*:\s*\$\w+/g, ''));
  return /^\s*(query\b|fragment\b|\{)/.test(text) && /^[\w\s{},:.@]*$/.test(outside) && rest.every((list) => /^[\s,]*$/.test(list))
    && inside.every((list) => (list.match(/\b\w+(?=\s*:)/g) ?? []).every(isPlainName));
}

function isPlainField(field) {
  const { keys, value } = field;
  const name = keys.at(-1) ?? '';
  if (!keys.every(isPlainName)) return false;
  if (value === '') return /^[a-z_-]+$/i.test(name); // "?x7Kp": the name itself can be a code
  if (name === 'operationName') return /^\w+$/.test(value);
  return isPlain(value) || (isTextField(field) && isPlainQuery(String(value)));
}

/** True when every part of a call can be read and none of them can say who is calling. Its cookies are not looked at. */
function isHarmless(step) {
  const canBeRead = !step.body || parseJson(step.body) !== undefined || formFields(step)?.encoded === true;
  return canBeRead && segmentsOf(step).map(safeDecode).every(isPlainPart) && requestFields(step).every(isPlainField)
    && step.headers.every(({ name, value }) => BROWSER_HEADER.test(name) || (!IDENTITY.test(name) && !CSRF.test(name) && isPlain(value)));
}

// ---------- whose record an id is ----------

// Parts of an answer that name somebody or something else than the record that the call made.
const OTHERS = /^(owner|user|author|creator|createdby|updatedby|member|account|org|organi[sz]ation|tenant|team|workspace|company|customer|parent|profile|me|viewer)s?$/i;
const bare = (text) => text.toLowerCase().replace(/[^a-z]/g, '');

/** True when the value at `path` of the answer to `step` is the id of what the step made, and not of its owner. */
function isOwnId(path, step) {
  const address = bare([segmentsOf(step).join(' '), ...operationNames(step)].join(' '));
  const names = path.filter((key) => typeof key === 'string');
  const last = names.at(-1) ?? 'id';
  const [, stem] = /^(.+?)_?(?:id|uuid|guid|gid)$/i.exec(last) ?? [];
  if (stem !== undefined && bare(stem) !== '' && !address.includes(bare(stem))) return false;
  return names.slice(0, -1).every((name) => !OTHERS.test(bare(name)) || address.includes(bare(name).replace(/s$/, '')));
}

// ---------- the steps ----------

const hasWorked = (step) => !step.leftOut && step.status < 400;

// A sign-in sends a password and an address. Without the address nobody else can be signed in.
function findSignIn(steps) {
  const typed = (step) => requestFields(step).filter(({ where, value }) => where !== 'query' && typeof value === 'string' && value !== '');
  const passwordsOf = (step) => typed(step).filter(({ keys }) => keys.some((key) => PASSWORD_FIELD.test(key)));
  const accountOf = (step) => typed(step).find(({ keys }) => ACCOUNT_FIELD.test(keys.at(-1) ?? ''));
  const index = steps.findIndex((step) => hasWorked(step) && step.status > 0 && passwordsOf(step).length > 0 && accountOf(step) !== undefined);
  return index === -1 ? null : { index, account: accountOf(steps[index]), passwords: passwordsOf(steps[index]) };
}

const cookieNames = (step) => step.headers.filter(({ name }) => COOKIE.test(name)).flatMap(({ value }) => value.split(';').map((pair) => pair.split('=')[0].trim()));

// What GraphQL answers to a call that worked. Without data a refusal could not be told from it.
const givesValue = (value) => (value !== null && typeof value === 'object' ? Object.entries(value).some(([key, item]) => key !== '__typename' && givesValue(item)) : value !== null && value !== undefined);
const hasGraphqlAnswer = (step) => [parseJson(step.responseBody) ?? {}].flat().every((answer) => !answer?.errors?.length && givesValue(answer?.data));

/** What the steps of a recording tell, as questions about the step at a place. `plan` comes from buildPlan(). */
function readSteps(steps, links, plan) {
  const signIn = findSignIn(steps);
  const start = signIn?.index ?? -1;
  const originOf = (step) => new URL(step.url).origin;
  const linksOf = steps.map((_, index) => (plan.steps[index].leftOut ? [] : links.filter(({ toStep, fromStep }) => toStep === index && !steps[fromStep].leftOut)));
  const linkAt = (index, where, at) => linksOf[index].find((link) => link.where === where && JSON.stringify(link.at) === JSON.stringify(at));
  const names = steps.map((step, index) => callName(step, new Set(linksOf[index].filter(({ where }) => where === 'path').map(({ at }) => at))));

  // What was sent with the sign-in, or before it, belongs to the app and not to the user.
  const early = new Set(steps.slice(0, start + 1).filter((step) => !step.leftOut).flatMap(sentValues));
  const isApps = (value, link) => (link ? link.fromStep < start : early.has(String(value)));

  // The headers of a step, in the words of `plan`, by what they say.
  const headerKind = (index, { name, value }) => {
    if (COOKIE.test(name)) return 'cookie';
    if (CSRF.test(name)) return 'token';
    if (!IDENTITY.test(name)) return 'plain';
    const at = steps[index].headers.findIndex((header) => header.name.toLowerCase() === name.toLowerCase());
    return isApps(value ?? steps[index].headers[at].value, linkAt(index, 'header', at)) ? 'app' : 'identity';
  };
  const headersOf = (index, ...kinds) => plan.steps[index].headers.filter((header) => kinds.includes(headerKind(index, header)));

  // The cookies of the session: those that the sign-in or a later answer set. When none did, any cookie can be it, but
  // after a sign-in that gave a token the cookies are something else.
  const session = start === -1 ? new Set() : new Set(steps.slice(start).filter((step) => !step.leftOut).flatMap((step) => step.setCookies ?? []));
  const hasTokens = start !== -1 && steps.some((step, index) => index > start && !step.leftOut && headersOf(index, 'identity').length > 0);
  const isSession = (name) => (session.size > 0 ? session.has(name) : !hasTokens);
  const sendsSession = (index) => {
    const sent = cookieNames(steps[index]);
    if (sent.length > 0) return sent.some(isSession);
    // Chrome records some requests without their Cookie header.
    if (headersOf(index, 'cookie').length > 0) return session.size > 0 || !hasTokens;
    return steps.slice(0, index).some((step, at) => at >= start && !step.leftOut && originOf(step) === originOf(steps[index]) && (step.setCookies ?? []).length > 0);
  };

  const fieldsOf = (index) => requestFields(steps[index]).filter(({ value }) => isGiven(value)).map((field) => ({ ...field, link: linkAt(index, field.where, field.at) }));
  // Tokens in the address are taken out of a call without sign-in. A body without its token would be another call.
  const secretsIn = (index, inQuery) => fieldsOf(index).filter(({ where, keys, value, link }) =>
    (where === 'query') === inQuery && typeof value === 'string' && keys.some((key) => SECRET_FIELD.test(key) && !CSRF.test(key)) && (keys.some((key) => PASSWORD_FIELD.test(key)) || !isApps(value, link)));

  const isToken = ({ where, at, fromPath, toStep }) => where === 'header' || isSecretName(lastName(fromPath))
    || (where !== 'path' && fieldsOf(toStep).some((field) => field.where === where && JSON.stringify(field.at) === JSON.stringify(at) && field.keys.some(isSecretName)));
  const recordLinks = linksOf.map((own) => own.filter((link) => !isToken(link)));

  // An id that the recording sends as it was: the record was there before this run.
  const hasOldId = steps.map((step, index) => {
    if (plan.steps[index].leftOut) return false;
    const inPath = segmentsOf(step).some((segment, at) => segment !== '' && !linkAt(index, 'path', at) && (DIGITS.test(segment) || isIdLike(safeDecode(segment))) && !isApps(safeDecode(segment)));
    return inPath || fieldsOf(index).some(({ keys, value, link }) => !link && !isApps(value) && (UUID.test(value) || (isIdName(keys.at(-1) ?? '') && (DIGITS.test(value) || isIdLike(value)))));
  });

  // The record was made by this run: the answer to a POST gave its id, and no call had sent the id before.
  const isMade = ({ fromStep, fromPath, value }) => fromStep > start && hasWorked(steps[fromStep]) && steps[fromStep].method === 'POST' && !isRead(steps[fromStep])
    && isOwnId(fromPath, steps[fromStep]) && !steps.slice(0, fromStep + 1).some((step) => !step.leftOut && sentValues(step).includes(value));

  // A short id, such as 42, stands in many texts by chance. It counts as given before only under the name of an id.
  const namedIds = (step) => leaves(parseJson(step.responseBody)).filter(({ value, path }) => isGiven(value) && isIdName(lastName(path)));
  const idsGiven = steps.map((step) => new Set(step.leftOut ? [] : namedIds(step).map(({ value }) => String(value))));
  const wasGiven = (id, index) => steps.slice(0, index).some((step, at) => idsGiven[at].has(id) || (isIdLike(id) && !step.leftOut && (step.responseBody ?? '').includes(id)));

  // A POST that gave the id of something new. It adds a record and changes none, also below an old one. `place` is that of a write in a batch.
  const makesRecord = (index, place = null) => steps[index].method === 'POST' && namedIds(steps[index]).some(({ value, path }) => {
    const id = String(value);
    return isAt(place, path) && isOwnId(path, steps[index]) && !wasGiven(id, index) && !steps.slice(0, index + 1).some((step) => !step.leftOut && sentValues(step).includes(id));
  });

  // A write that names no record of this run and makes none, such as one that saves a setting. In a batch one such part is enough.
  const namesNoRecord = (index) => writePlaces(steps[index]).some((place) =>
    !makesRecord(index, place) && !recordLinks[index].some((link) => isMade(link) && (link.where !== 'body' || isAt(place, link.at))));

  // ---------- a recording without its sign-in ----------

  // A read of which every part is known to be harmless cannot sign anybody in. So a cookie that its answer sets is one that everybody gets.
  const canSignIn = (index) => !isRead(steps[index]) || SIGNS_IN.test(names[index]) || graphqlTexts(steps[index]).some((text) => SIGNS_IN.test(text)) || !isHarmless(steps[index]);
  /** For each step what its cookies say: 'none', 'everybody' (only such as everybody gets), or 'unknown'. */
  const cookiesSay = (() => {
    const given = new Map(); // address -> the names of the cookies that everybody gets
    return steps.map((step, index) => {
      const known = given.get(originOf(step)) ?? new Set();
      const sent = cookieNames(step);
      const says = sent.length > 0 ? (sent.every((name) => known.has(name)) ? 'everybody' : 'unknown') : known.size > 0 ? 'unknown' : 'none';
      const hadNone = says === 'none' && step.headers.some(({ name }) => FROM_NETWORK.test(name));
      const isForEverybody = !step.leftOut && (says === 'everybody' || hadNone) && !canSignIn(index);
      const set = step.setCookies ?? [];
      given.set(originOf(step), new Set(isForEverybody ? [...known, ...set] : [...known].filter((name) => !set.includes(name))));
      return says;
    });
  })();

  // The steps that the page surely sent before it was signed in, when the recording holds no sign-in. All of this has to be so, or the step stays
  // in the test: its cookies are such as everybody gets; every later call to the address, reads too, has a token or a key; and no recorded
  // answer gave that one, so it came from a sign-in elsewhere.
  // Nothing else in it can say who is calling.
  const withTokens = steps.map((_, index) => headersOf(index, 'token', 'identity').length > 0);
  const hasToken = (index) => withTokens[index];
  const isBeforeToken = (index) => {
    const later = steps.flatMap((step, at) => (at > index && !step.leftOut && originOf(step) === originOf(steps[index]) ? [at] : []));
    const from = later.findIndex(hasToken);
    if (from === -1) return false;
    const withToken = later.slice(from);
    return withToken.every(hasToken) && withToken.filter((at) => isRead(steps[at])).length > 1 && headersOf(withToken[0], 'token', 'identity').every(({ ref }) => ref === undefined);
  };
  const isBeforeSignIn = (index) => start === -1 && cookiesSay[index] === 'everybody' && isHarmless(steps[index]) && isBeforeToken(index);

  // Without a name its text tells one GraphQL operation from another.
  const callKeys = steps.map((step, index) => JSON.stringify([originOf(step), names[index], ...(isGraphql(step) && operationNames(step).length === 0 ? [parseJson(step.body)].flat().map((operation) => operation?.query) : [])]));
  // True when the page sent the same call, perhaps with other values, while surely nobody was signed in.
  const isAlsoBefore = (index) => steps.slice(0, index).some((step, at) => !step.leftOut && callKeys[at] === callKeys[index] && !hasToken(at)
    && (start === -1 ? cookiesSay[at] === 'none' || isBeforeSignIn(at) : at < start && cookiesSay[at] !== 'unknown'));

  return { isBeforeSignIn, isAlsoBefore, signIn, start, names, linksOf, recordLinks, headersOf, sendsSession, secretsIn, fieldsOf, hasOldId, isMade, makesRecord, namesNoRecord, isApps };
}

// ---------- another user ----------

// The steps that made the records under which the record of a step was made: the room of an invite.
function stepsAbove(index, recordLinks, seen = new Set()) {
  for (const { fromStep } of recordLinks[index]) {
    if (seen.has(fromStep)) continue;
    seen.add(fromStep);
    stepsAbove(fromStep, recordLinks, seen);
  }
  return seen;
}

/** True when a write can change a record that the run did not make. The room in the address of an invite that the run made is not changed. */
function changesOldRecord(index, { recordLinks, hasOldId, isMade, makesRecord }) {
  if (hasOldId[index]) return true;
  const isBelowOld = ({ fromStep }) => recordLinks[index].some((link) => isMade(link) && stepsAbove(link.fromStep, recordLinks).has(fromStep));
  return !makesRecord(index) && recordLinks[index].some((link) => !isMade(link) && !isBelowOld(link));
}

/**
 * The records of the first user to ask for at a step, as lists of the steps that made them. In each list one record is the
 * wrong one, with those it hangs under: an invite with its room. All others are the second user's own. A room
 * without its own invite is not asked for, because such a pair is never found.
 */
function foreignSets(index, { recordLinks, isMade }) {
  const above = (at) => stepsAbove(at, recordLinks);
  const here = [...new Set(recordLinks[index].map(({ fromStep }) => fromStep))];
  const made = here.filter((step) => recordLinks[index].filter(({ fromStep }) => fromStep === step).every(isMade));
  const withParents = (step) => [...here.filter((other) => above(step).has(other)), step];
  const singles = made.filter((step) => !here.some((other) => above(other).has(step))).flatMap((step) => [withParents(step), [step]]);
  const all = [...new Set(made.flatMap(withParents))];
  const sets = (made.length === 0 ? [] : [all, ...singles]).map((set) => set.toSorted((a, b) => a - b));
  return [...new Map(sets.map((set) => [set.join(), set])).values()];
}

/** Why the second user cannot send a step itself, or ''. */
function secondCannot(index, facts, steps) {
  const { signIn, hasOldId, headersOf, secretsIn } = facts;
  const unknown = headersOf(index, 'token', 'identity').find(({ name, ref }) => ref === undefined && !facts.isApps(steps[index].headers.find((header) => header.name === name)?.value));
  if (unknown) return `sends ${unknown.name}, and no recorded answer gave its value`;
  if (index === signIn.index) return '';
  if (hasOldId[index]) return 'sends an id from the recording, and that record is the first user\'s';
  if ([...secretsIn(index, true), ...secretsIn(index, false)].some(({ link }) => !link)) return 'sends a password or a token that no recorded answer gave';
  return '';
}

// Every step that has to come first, so that `index` can be sent: those whose answers it takes values from.
function neededBy(index, linksOf, seen = new Set()) {
  if (seen.has(index)) return seen;
  seen.add(index);
  for (const { fromStep } of linksOf[index]) neededBy(fromStep, linksOf, seen);
  return seen;
}

const NO_SECOND_SIGN_IN = 'the recording has no sign-in call with an address and a password. Record again from the sign-in page.';
const NO_RECORDS = 'no call sends the id of a record that an earlier call of the recording made.';

// Why no step can be sent by a second user, or ''.
function whyNoSecond(facts, plan, steps) {
  if (facts.signIn === null) return NO_SECOND_SIGN_IN;
  const reason = secondCannot(facts.signIn.index, facts, steps);
  if (reason !== '') return `the sign-in ${reason}.`;
  const taken = plan.secrets.find(({ name }) => ['EMAIL_2', 'PASSWORD_2'].includes(name));
  return taken ? `the recording itself signs in with two accounts and needs ${taken.name}.` : '';
}

// ---------- all of it ----------

const OLD_RECORD = 'it changes a record that was there before the run, and only records that the run made are used';

const NO_RECORD = 'it names no record that the run made, and its answer gave no id of a new one, so it can change something that was there before the run, such as a setting';

// Why a call cannot be sent without sign-in, or ''.
function whyNotAlone(index, { secretsIn, names }) {
  if (secretsIn(index, false).length > 0) return 'it has a password or a token in its body';
  return SIGN_OUT.test(names[index]) ? 'it ends the session, and most sites answer the same without one' : '';
}

const BEFORE_SIGN_IN = 'the page itself sent it before it had a token, with no more than a cookie that everybody gets, so it looks open on purpose';

// Why no refusal of a call could be told from its real answer, or ''.
function whyUnusable(step) {
  if (!hasWorked(step)) return `it was recorded with the status ${step.status}, so nothing shows that the call is right`;
  if (step.status >= 300 && step.status !== 304) return 'it was recorded with a redirect, and a refusal can look the same';
  return isGraphql(step) && !hasGraphqlAnswer(step) ? 'its recorded answer held no data, an empty list for example, so a refusal would look the same. A hole here stays unseen. Record it again when there is something in it, and it is tested' : '';
}

/** The kinds of refusal that fit the step at `index`, as { kind, reason, sets }. `reason` is why it cannot be tested, or ''. */
function kindsAt(index, steps, facts, noSecond) {
  const { headersOf, fieldsOf, hasOldId, recordLinks, linksOf } = facts;
  const isWrite = !isRead(steps[index]);
  const old = isWrite && changesOldRecord(index, facts) ? OLD_RECORD : '';
  const unnamed = isWrite && facts.namesNoRecord(index) ? NO_RECORD : '';
  const hasTokenTwice = fieldsOf(index).some(({ keys }) => keys.some((key) => CSRF.test(key)));
  const noToken = isWrite && headersOf(index, 'token').length > 0 ? [{ kind: NO_TOKEN, reason: old || (hasTokenTwice ? 'it has the token in its address or its body too' : unnamed), sets: [undefined] }] : [];

  const blocked = [...neededBy(index, linksOf)].map((at) => [at, noSecond === '' ? secondCannot(at, facts, steps) : '']).find(([, reason]) => reason !== '');
  const sets = foreignSets(index, facts);
  const reason = blocked ? `step ${blocked[0] + 1} ${blocked[1]}` : sets.length === 0 ? 'no POST of this recording gave its id, so nothing shows whose record it is' : unnamed;
  const hasId = recordLinks[index].length > 0 || hasOldId[index];
  return [{ kind: NO_SIGN_IN, reason: old || whyNotAlone(index, facts) || (facts.isBeforeSignIn(index) ? BEFORE_SIGN_IN : unnamed), sets: [undefined] }, ...noToken, ...(hasId && noSecond === '' ? [{ kind: OTHER_USER, reason, sets }] : [])];
}

// The steps that the second user sends itself, so that it can send those at `indexes`.
function ownSteps(indexes, steps, facts) {
  if (indexes.length === 0) return new Set();
  const { signIn, linksOf } = facts;
  // A step that sets a cookie can be a part of the sign-in, or choose what the session sees.
  const setsCookie = steps.flatMap((step, index) => (index < indexes.at(-1) && hasWorked(step) && (step.setCookies ?? []).length > 0 ? [index] : []))
    .filter((index) => [...neededBy(index, linksOf)].every((at) => secondCannot(at, facts, steps) === ''));
  return new Set([signIn.index, ...setsCookie, ...indexes].flatMap((index) => [...neededBy(index, linksOf)]));
}

// The calls that a person marked as open. `isOpen` notes which marks were used.
function readMarks(openCalls) {
  const marks = openCalls.map(plain).filter(Boolean);
  const used = new Set();
  const isOpen = (kind, call) => {
    const fitting = marks.filter((mark) => [call, `${kind.mark}: ${call}`].includes(mark));
    fitting.forEach((mark) => used.add(mark));
    return fitting.length > 0;
  };
  return { marks, used, isOpen };
}

// What can become of a recorded step. Each step is one of these, so the numbers add up.
const STATES = ['tested', 'repeated', 'leftOut', 'open', 'early', 'notSignedIn', 'notReplayed'];

/** Each note once, with the steps that it is about when they are several. */
function countedNotes(found) {
  const numbers = new Map();
  found.forEach(({ notes }, index) => notes.forEach((note) => numbers.set(note, [...numbers.get(note) ?? [], index + 1])));
  return [...numbers].map(([note, at]) => (at.length === 1 ? note : `${note} (${at.length} calls: steps ${at.slice(0, -1).join(', ')} and ${at.at(-1)})`));
}

/**
 * What the refusal test of a recording sends. `calls` are the calls that must be refused: { index, kind, call, foreign },
 * `index` is the place in `steps` and `foreign` are the steps whose records are the first user's. `own` are the steps that the second user
 * sends itself. `second` is { calls, reason }: how many calls need the second account, and why none can be made.
 * `notes` are the calls that are not tested, with the reason. `counts` says how many steps became what, see STATES.
 */
export function planRefusals(steps, links, plan, { openCalls } = NO_CHOICES) {
  const facts = readSteps(steps, links, plan);
  const { signIn, start, names, headersOf, sendsSession, secretsIn } = facts;
  const { marks, used, isOpen } = readMarks(openCalls);
  const noSecond = whyNoSecond(facts, plan, steps);
  const isSignedIn = (index) => headersOf(index, 'identity').length > 0 || secretsIn(index, true).length > 0 || sendsSession(index);

  // What becomes of each step: the tests and the notes for it, or why it has none.
  const found = steps.map((step, index) => {
    const none = { tests: [], notes: [], isMarked: false };
    if (step.leftOut) return { ...none, state: 'notReplayed' };
    if (index <= start) return { ...none, state: 'early' };
    if (!isSignedIn(index)) return { ...none, state: 'notSignedIn' };
    const unusable = whyUnusable(step);
    if (unusable !== '') return { ...none, notes: [`${names[index]}: ${unusable}`] };
    const kinds = kindsAt(index, steps, facts, noSecond).map((one) => ({ ...one, isMarked: isOpen(one.kind, names[index]) }));
    const used = kinds.filter((one) => !one.isMarked);
    return {
      tests: used.filter(({ reason }) => reason === '').flatMap(({ kind, sets }) => sets.map((foreign) => ({ index, kind: kind.mark, call: names[index], foreign }))),
      notes: used.filter(({ reason }) => reason !== '').map(({ kind, reason }) => `${kind.mark}: ${names[index]}: ${reason}`),
      isMarked: used.length < kinds.length,
    };
  });

  // The same call needs one test.
  const tested = found.flatMap(({ tests }) => tests);
  const keys = tested.map(({ index, kind, foreign }) => JSON.stringify([kind, steps[index].method, steps[index].url, steps[index].body, foreign]));
  const calls = tested.filter((_, at) => keys.indexOf(keys[at]) === at);
  const testedSteps = new Set(calls.map(({ index }) => index));
  const stateOf = ({ state, tests, notes }, index) => state ?? (testedSteps.has(index) ? 'tested' : tests.length > 0 ? 'repeated' : notes.length > 0 ? 'leftOut' : 'open');
  const states = found.map(stateOf);
  const numberOf = (state) => states.filter((one) => one === state).length;
  const counts = { steps: steps.length, ...Object.fromEntries(STATES.map((state) => [state, numberOf(state)])) };
  const others = calls.filter(({ foreign }) => foreign !== undefined);
  const unused = marks.filter((mark) => !used.has(mark)).map((mark) => `"${mark}" in "Calls not to check" fits no call.`);
  const isMarked = [...used].some((mark) => ![NO_SIGN_IN, NO_TOKEN].some((kind) => mark.startsWith(`${kind.mark}:`)));
  return {
    calls, own: ownSteps(others.map(({ index }) => index), steps, facts), signIn, names, headersOf,
    notes: [...countedNotes(found), ...unused], counts, isAlsoBefore: facts.isAlsoBefore,
    isAllOpen: calls.length === 0 && used.size > 0,
    second: { calls: others.length, reason: noSecond || (others.length === 0 && !isMarked ? NO_RECORDS : '') },
    queryTokens: (index) => secretsIn(index, true).map(({ keys: [name] }) => name),
    fieldKey: (index, { where, at }) => fieldKey(index, where, at),
  };
}

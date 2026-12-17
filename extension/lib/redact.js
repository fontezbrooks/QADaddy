// Pure: takes the secrets out of the entries of a recording that is saved. Each secret is replaced by a stand-in,
// the same one everywhere, so the engine still finds where a value came from and the file gives the same script.
// The entries are walked twice by the same code: once to note the secrets, once to replace them.
import { PASSWORD_FIELD, PLAIN_SEGMENT, SECRET_FIELD, SECRET_HEADER, hardCoded, isHardCodedHeader, secretFields } from './codegen.js';
import { SCHEME, correlate, formFields, isIdLike, isLinkable, leaves, parseJson } from './correlate.ts';
import { entryToStep } from './har.ts';

// Names that hold a secret in an answer. Not in a request: a script sends such a value as it was recorded.
const SECRET_ANSWER_FIELD = /session|jwt|signature|csrf|xsrf|cookie|(backup|recovery).?code|^(authorization|key|otp|pin|sid|sig)$/i;
// Names under which a number of any length is a secret, as under that of a password. Elsewhere a short one is a count: `tokens: 42`.
const SECRET_CODE_FIELD = /(backup|recovery).?code|^(otp|pin)$/i;
// Headers no script sends unless they are linked, so more names can count. ":authority" is the host in HTTP/2.
const SECRET_UNSENT_HEADER = /^(?!:).*(auth|key|session|signature|credential|csrf|xsrf)/i;
const DIGITS = /^\d{6,}$/;
// A token or a password this long is also replaced inside a longer text. A shorter one is too likely to be a part of a word.
const MIN_LONG = 12;
const JWTS = /(?<![\w-])eyJ[\w-]{6,}(?:\.[\w-]*){2,4}/g;
const FIRST_STAND_IN_NUMBER = 900_000_000_000;

// ---------- stand-ins ----------

const toBase64Url = (value) => btoa(JSON.stringify(value)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');

function expiryOf(token) {
  try {
    const { exp } = JSON.parse(atob(token.split('.')[1].replaceAll('-', '+').replaceAll('_', '/')));
    return typeof exp === 'number' ? exp : null;
  } catch {
    return null; // not a JWT
  }
}

/** The stand-in for secret number `number`. The engine treats it as it treats the secret: it links, is encoded and expires the same. */
function standInFor(value, number) {
  if (typeof value === 'number' || DIGITS.test(value)) return String(FIRST_STAND_IN_NUMBER + number);
  const expiry = expiryOf(value);
  if (expiry !== null && isLinkable(value)) return `${toBase64Url({ redacted: number })}.${toBase64Url({ exp: expiry })}.redacted`;
  const isSameKind = (candidate) => [isIdLike, isLinkable, (text) => PLAIN_SEGMENT.test(text)].every((is) => is(candidate) === is(value));
  const idLike = [`qadaddy-redacted-${number}`, `qadaddy-redacted-${number}=`, `qadaddy~redacted-${number}`, `qadaddy:redacted-${number}`];
  return (isLinkable(value) && idLike.find(isSameKind)) || `(redacted ${number})`;
}

// ---------- secrets inside a text ----------

// `"name": `, `name=`, `\"name\":`: a name and what separates it from its value.
const NAME = /(?<![\w.$%[\]-])([\w.$%[\]-]+)\\*["']?\s*([:=])\s*/g;
// <name>value</name>, and <input name="name" value="value"> or <meta name="name" content="value">.
const ELEMENT = /(<([\w:.-]+)(?:\s[^<>]*)?>\s*(?:<!\[CDATA\[)?)([^<]+?)(?=(?:\]\]>)?\s*<\/)/g;
const ATTRIBUTE = /(\bname=["']([^"'<>]+)["'][^<>]{0,200}?\s(?:value|content)=["'])([^"'<>]+)/g;
// "://user:password@", and "Bearer abc123": a value with a digit, so that "basic plan" is not one.
const USER_INFO = /(:\/\/[^\s/:@"']*:)([^\s/@"']+)(?=@)/g;
const AFTER_SCHEME = /\b((?:bearer|basic)\s+)(?=[^\s"']*\d)([\w.~+/-]{6,}=*)/gi;
// JSON in which every quote is written as %22.
const ENCODED_JSON = /^[^\s"&=?]*%22[^\s"&=?]*$/;

const tryTo = (convert) => (text) => {
  try {
    return convert(text);
  } catch {
    return text;
  }
};
const decodePercent = tryTo(decodeURIComponent);
const encodePercent = tryTo(encodeURIComponent);
const same = (text) => text;
const inQuotes = (text) => JSON.stringify(text).slice(1, -1);

// How a value after a name is written. `\"` is a quote of a JSON text inside a JSON text.
const VALUES = [
  { pattern: /"((?:[^"\\]|\\.)*)"/y, quote: () => '"', decode: tryTo((text) => JSON.parse(`"${text}"`)), encode: inQuotes },
  { pattern: /'((?:[^'\\]|\\.)*)'/y, quote: () => "'", decode: (text) => text.replace(/\\(.)/g, '$1'), encode: same },
  { pattern: /\\+"([^"\\]*)\\+"/y, quote: (match) => match.slice(0, match.indexOf('"') + 1), decode: same, encode: same },
  { pattern: /(\d{6,})(?![\w.-])/y, quote: () => '', decode: same, encode: same },
  { pattern: /(?!=)([^&\s"'<>#;,\\]+)/y, quote: () => '', decode: decodePercent, encode: encodePercent, isBare: true },
];

// What follows a name and is no value: `token: null`, `data: {`, `authorization: Bearer abc`.
const NO_VALUE = /^(null|true|false|undefined|bearer|basic|[{[(].*)$/i;

function valueAt(text, index, isBareAllowed) {
  for (const { pattern, quote, decode, encode, isBare } of VALUES) {
    if (isBare && !isBareAllowed) continue;
    pattern.lastIndex = index;
    const match = pattern.exec(text);
    if (match === null || (isBare && NO_VALUE.test(match[1]))) continue;
    const mark = quote(match[0]);
    return { end: pattern.lastIndex, value: decode(match[1]), write: (value) => `${mark}${encode(value)}${mark}` };
  }
  return null;
}

/**
 * `text` with the value after each secret name given to `visit.secret`: JSON, a query string, code or XML inside a text.
 * In a request `password: $password` is GraphQL and has no value. In an answer `password: abc` is YAML or a log line.
 */
function cleanNamed(text, visit, { isSecretName, isAnswer }) {
  const pieces = [];
  let done = 0;
  for (const match of text.matchAll(NAME)) {
    const start = match.index + match[0].length;
    const found = match.index >= done && isSecretName(match[1]) ? valueAt(text, start, isAnswer || match[2] === '=') : null;
    if (found === null || found.value === '') continue;
    const value = visit.secret(found.value);
    pieces.push(text.slice(done, start), value === found.value ? text.slice(start, found.end) : found.write(value));
    done = found.end;
  }
  const inMarkup = (whole, before, name, value) => (isSecretName(name) ? `${before}${visit.secret(value)}` : whole);
  const always = (whole, before, value) => `${before}${visit.secret(value)}`;
  return [...pieces, text.slice(done)].join('')
    .replace(ELEMENT, inMarkup).replace(ATTRIBUTE, inMarkup).replace(USER_INFO, always).replace(AFTER_SCHEME, always);
}

// A value that is written in another way there. Text that does not change keeps its exact form.
function recode(raw, decode, encode, clean) {
  const value = decode(raw);
  const cleaned = clean(value);
  return cleaned === value ? raw : encode(cleaned);
}

const isRequestSecretName = (name) => SECRET_FIELD.test(name);
const isAnswerSecretName = (name) => SECRET_FIELD.test(name) || SECRET_ANSWER_FIELD.test(name);

const REQUEST = { isSecretName: isRequestSecretName, isAnswer: false };
const ANSWER = { isSecretName: isAnswerSecretName, isAnswer: true };

/** `text` with the secrets in it given to `visit`, those with a name and those known from elsewhere. `place` is REQUEST or ANSWER. */
function cleanText(text, visit, place) {
  if (ENCODED_JSON.test(text)) return recode(text, decodePercent, encodePercent, (json) => visit.known(cleanNamed(json, visit, place), place));
  return visit.known(cleanNamed(text, visit, place), place);
}

// What to do with the value of a parameter or a form field: the engine takes it for a secret, or it is a text.
const fieldCleaner = (name, isSecret, visit) => (value) =>
  (isSecret ? visit.secret(value, { isTyped: PASSWORD_FIELD.test(name) }) : cleanText(value, visit, REQUEST));

// ---------- walking an entry ----------

/** A JSON value with each string and number given to `clean(value, path)`, and each field name to `visit.known`. */
function mapJson(value, visit, clean, path = []) {
  if (Array.isArray(value)) return value.map((item, index) => mapJson(item, visit, clean, [...path, index]));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [visit.known(key), mapJson(item, visit, clean, [...path, key])]));
  }
  return typeof value === 'string' || typeof value === 'number' ? clean(value, path) : value;
}

// Always written anew: a text in which a name is there twice holds a value that the parsed JSON does not have.
const cleanJson = (json, visit, clean) => JSON.stringify(mapJson(json, visit, clean));

const decodeQuery = (raw) => new URLSearchParams(`v=${raw}`).get('v');

// `isField(at)` says whether the engine takes the parameter at that index for a secret.
function cleanUrl(text, visit, isField) {
  const { origin, pathname, search } = new URL(text);
  const path = pathname.split('/').map((segment) => recode(segment, decodePercent, encodePercent, (value) => cleanText(value, visit, REQUEST))).join('/');
  let at = -1;
  const query = search.slice(1).split('&').map((parameter) => {
    if (parameter === '') return parameter; // URLSearchParams does not count these
    at += 1;
    const [, name, value] = /^([^=]*=?)(.*)$/s.exec(parameter);
    return `${visit.known(name)}${recode(value, decodeQuery, encodePercent, fieldCleaner(name, isField(at), visit))}`;
  }).join('&');
  return `${origin}${path}${search === '' ? '' : `?${query}`}`;
}

// "a=1; b=2", or the first part of a Set-Cookie line.
const cleanCookies = (text, visit) => text.replace(/([^=;]*=)?([^;]*)/g, (pair, name = '', value) => {
  const [space] = /^\s*/.exec(value);
  return `${name}${space}${visit.cookie(value.slice(space.length))}`;
});
const cleanSetCookie = (text, visit) => text.split('\n').map((line) => line.replace(/^[^;]*/, (pair) => cleanCookies(pair, visit))).join('\n');

const isSecretHeader = (name) => SECRET_HEADER.test(name) || SECRET_FIELD.test(name) || (!isHardCodedHeader(name) && SECRET_UNSENT_HEADER.test(name));

function cleanHeader({ name, value }, visit) {
  if (/^cookie$/i.test(name)) return { name, value: cleanCookies(value, visit) };
  if (/^set-cookie$/i.test(name)) return { name, value: cleanSetCookie(value, visit) };
  if (!isSecretHeader(name)) return { name, value: cleanText(value, visit, REQUEST) };
  const [, scheme = '', token = value] = SCHEME.exec(value) ?? [];
  return { name, value: `${scheme}${visit.secret(token, { isTyped: true })}` };
}

const isPasswordPath = (path) => path.some((key) => typeof key === 'string' && PASSWORD_FIELD.test(key));

// `isField(where, at)` says whether the engine takes the field for a secret.
function cleanRequestBody(step, visit, isField) {
  const json = parseJson(step.body);
  if (json !== null && typeof json === 'object') {
    return cleanJson(json, visit, (value, path) => {
      const isTyped = isPasswordPath(path);
      if (isField('body', path) || (isTyped && typeof value === 'number')) return visit.secret(value, { isTyped });
      return typeof value === 'string' ? cleanText(value, visit, REQUEST) : visit.known(value);
    });
  }
  const form = formFields(step);
  if (form === null) return cleanText(step.body, visit, REQUEST);
  const encode = form.encoded ? encodePercent : same;
  const pieces = form.fields.flatMap(({ name, value, start, end }, at) => {
    const before = step.body.slice(at === 0 ? 0 : form.fields[at - 1].end, start);
    return [cleanText(before, visit, REQUEST), recode(step.body.slice(start, end), () => value, encode, fieldCleaner(name, isField('form', at), visit))];
  });
  return [...pieces, cleanText(step.body.slice(form.fields.at(-1)?.end ?? 0), visit, REQUEST)].join('');
}

function cleanAnswer(text, visit) {
  const json = parseJson(text);
  const only = text.trim();
  // An answer that is one value and nothing else: a token, as some sign-ins return it.
  if (json === undefined && isLinkable(only)) return text.replace(only, () => visit.secret(only, { isWeak: true }));
  if (json === undefined) return cleanText(text, visit, ANSWER);
  return cleanJson(json, visit, (value, path) => {
    const names = path.filter((key) => typeof key === 'string');
    const isNamed = names.some(isAnswerSecretName) && (typeof value === 'string' || DIGITS.test(String(value)) || isPasswordPath(path) || names.some((name) => SECRET_CODE_FIELD.test(name)));
    if (isNamed || (path.length === 0 && isLinkable(value))) return visit.secret(value, { isWeak: !names.some(isRequestSecretName) });
    return typeof value === 'string' ? cleanText(value, visit, ANSWER) : visit.known(value);
  });
}

/** A saved entry (from recording.js) with all its text walked by `visit`. */
function cleanEntry(entry, index, fieldKeys, visit) {
  const { request, response } = entry;
  const isField = (where, at) => fieldKeys.has(`${index}:${where}:${JSON.stringify(at)}`);
  const clean = (header) => cleanHeader(header, visit);
  return {
    ...entry,
    request: {
      ...request,
      url: cleanUrl(request.url, visit, (at) => isField('query', at)),
      headers: request.headers.map(clean),
      ...(request.postData ? { postData: { ...request.postData, text: cleanRequestBody(entryToStep(entry), visit, isField) } } : {}),
    },
    response: {
      ...response,
      headers: response.headers.map(clean),
      content: response.content.text === undefined ? response.content : { ...response.content, text: cleanAnswer(response.content.text, visit) },
    },
  };
}

// An action of the page (from actions.js): its address, what was typed, and the words on the element, which its locator
// repeats. The words are a text for people, not data: only what is known as a secret from elsewhere is replaced in them.
const cleanAction = (action, visit) => ({
  ...action,
  page: cleanText(action.page, visit, REQUEST),
  ...(action.value === undefined ? {} : { value: cleanText(action.value, visit, REQUEST) }),
  ...(action.values === undefined ? {} : { values: action.values.map((value) => cleanText(value, visit, REQUEST)) }),
  ...(action.element === undefined ? {} : { element: { ...action.element, name: visit.known(action.element.name, ANSWER) } }),
  ...(action.row === undefined ? {} : { row: { rows: action.row.rows.map((part) => ({ ...part, id: visit.known(part.id) })), ...(action.row.locator === undefined ? {} : { locator: { ...action.row.locator, name: visit.known(action.row.locator.name, ANSWER) } }) } }),
  ...(action.locator === undefined ? {} : { locator: { ...action.locator, name: visit.known(action.locator.name, ANSWER) } }),
});

// ---------- the two visits ----------

// Digits are one secret whether an answer gives them as a number or as text. A short number is not its text: "1" is no password because 1 is.
const keyOf = (value) => (DIGITS.test(String(value)) ? String(value) : value);

/**
 * The visit that changes nothing and notes each secret in `notes`: value -> { isTyped, isWeak }.
 * `isTyped`: a password or a header, so an answer that repeats it is cleaned too. `isWeak`: only its name in an answer
 * says that it is a secret, so it is none when a script has to send it as it was recorded (`stays`).
 */
function noting(notes, stays) {
  const note = (value, { isTyped = false, isWeak = false } = {}) => {
    if (value === '' || (isWeak && stays.has(String(value)))) return value;
    const before = notes.get(keyOf(value)) ?? { isTyped: false, isWeak: true };
    notes.set(keyOf(value), { isTyped: isTyped || before.isTyped, isWeak: isWeak && before.isWeak });
    return value;
  };
  return {
    secret: note,
    // An answer can hold the same value without the encoding or the quotes of a cookie.
    cookie: (value) => {
      for (const form of [value, decodePercent(value), value.replace(/^"(.*)"$/, '$1')]) note(form);
      return value;
    },
    known: (value) => {
      if (typeof value === 'string') for (const [token] of value.matchAll(JWTS)) note(token);
      return value;
    },
  };
}

const escapePattern = (text) => text.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
const formEncode = (text) => new URLSearchParams([['', text]]).toString().slice(1);

// The ways a secret can be written inside a longer text.
const ENCODINGS = [
  same,
  inQuotes,
  (text) => text.replaceAll('/', '\\/'),
  formEncode,
  encodePercent,
  (text) => encodePercent(text).replace(/%../g, (code) => code.toLowerCase()),
  (text) => encodePercent(encodePercent(text)),
];

// A sentence, or a name such as "refresh_token" or "ACCESS_TOKEN": a field with a secret-looking name can hold one.
const WORDS = /\s|^[a-z_:.-]+$|^[A-Z_:.-]+$/;
// A secret that can be told from ordinary words, so that it can be looked for inside a longer text.
const isLong = (value, isTyped) => typeof value === 'string' && value.length >= MIN_LONG && (isTyped || !WORDS.test(value));

/** The visit that puts a stand-in in the place of each secret. `use` is told each secret it replaced. */
function replacing(standIns, use) {
  const forms = new Map([...standIns].filter(([value, { isTyped }]) => isLong(value, isTyped)).flatMap(([value, { standIn }]) =>
    ENCODINGS.map((encode) => [encode(value), { value, text: encode(standIn) }])));
  const pattern = forms.size === 0 ? null : new RegExp([...forms.keys()].toSorted((a, b) => b.length - a.length).map(escapePattern).join('|'), 'g');
  const replace = (value, { standIn }) => {
    use(keyOf(value));
    return typeof value === 'number' ? Number(standIn) : standIn;
  };
  const known = (value, { isAnswer = false } = {}) => {
    const found = standIns.get(keyOf(value));
    // A plain word is replaced only where an answer repeats what was typed. Elsewhere it is just a word.
    if (found && (isLinkable(value) || (isAnswer && found.isTyped))) return replace(value, found);
    if (pattern === null || typeof value === 'number') return value;
    return value.replace(pattern, (form) => {
      use(forms.get(form).value);
      return forms.get(form).text;
    });
  };
  const secret = (value) => {
    const found = standIns.get(keyOf(value));
    return value === '' || found === undefined ? known(value) : replace(value, found);
  };
  return { secret, cookie: secret, known };
}

// The id-like values of an answer that are a part of a secret: the session id inside a signed cookie.
function partsOfSecrets(entries, notes) {
  const secrets = [...notes].flatMap(([value, { isWeak }]) => (typeof value === 'string' && !isWeak ? [value] : []));
  const values = new Set(entries.flatMap(({ response }) => leaves(parseJson(response.content.text)).map(({ value }) => value)));
  return [...values].filter((value) => typeof value === 'string' && value.length >= MIN_LONG && isLinkable(value) && secrets.some((secret) => secret.includes(value)));
}

/**
 * `entries` (as recording.js writes them) and `actions` (as actions.js saves them) with a stand-in for each secret, and
 * `removed`, how many secrets that were. `typed` are the secrets that were typed: the actions no longer hold them, but
 * another one can repeat them. What counts as a secret is written in extension/README.md.
 */
export function removeSecrets(entries, actions = [], typed = []) {
  const steps = entries.map(entryToStep);
  const { links, unlinked } = correlate(steps);
  const stays = new Set(hardCoded(unlinked, steps, links).map(({ value }) => value));
  // Without the links: a linked password or token is a secret here too. The address of a sign-in (`optional`) is not.
  const fieldKeys = new Set(secretFields(steps, []).filter(({ optional }) => !optional).map(({ key }) => key));

  const notes = new Map();
  const visit = noting(notes, stays);
  entries.forEach((entry, index) => cleanEntry(entry, index, fieldKeys, visit));
  for (const value of typed) visit.secret(value, { isTyped: true });
  actions.forEach((action) => cleanAction(action, visit));
  for (const part of partsOfSecrets(entries, notes)) visit.secret(part, { isWeak: true });

  const standIns = new Map([...notes].map(([value, { isTyped }], index) => [value, { isTyped, standIn: standInFor(value, index + 1) }]));
  const replaced = new Set();
  const replacer = replacing(standIns, (secret) => replaced.add(secret));
  const cleaned = { entries: entries.map((entry, index) => cleanEntry(entry, index, fieldKeys, replacer)), actions: actions.map((action) => cleanAction(action, replacer)) };
  return { ...cleaned, removed: replaced.size };
}

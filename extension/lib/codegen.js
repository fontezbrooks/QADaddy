// Pure: turns steps + links (from correlate.js) into a TypeScript or bash script.
import { formFields, isIdLike, leaves, parseJson } from './correlate.js';

const SECRET_HEADER = /^(authorization|cookie|x-.*(token|key|secret|auth|csrf).*)$/i;
// ponytail: a query parameter, JSON body field or form field is a secret by its name alone. "tokenType" is
// caught too, and a secret under a plain name ("key", "pin") is not. Score the value if this bites.
const SECRET_FIELD = /pass(word|wd|phrase|code)|pwd|secret|token|credential|(api|access|private)[-_]?key/i;
// Names a secret field must not take: bash sets PWD and OLDPWD itself, so they are never "not
// set", and the bash script keeps responses and the values read from them in R1, R1_DATA_ID...
const TAKEN_VARIABLE = /^(PWD|OLDPWD|R\d+(_.*)?)$/;
const KEPT_HEADER = /^(content-type|x-.+)$/i; // browser noise (user-agent, sec-*, referer...) is dropped
const JS_IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const JQ_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const EMPTY = 'No requests to replay: record some fetch/XHR calls first.';

// ---------- plan: the language-neutral shape both generators render ----------

const pathKey = (path) => JSON.stringify(path);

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
    return link ? toRef(link) : null;
  };
  const segments = url.pathname.split('/').map((segment, index) => [refAt('path', index) ?? segment]);
  const params = [...url.searchParams].map(([name, value], index) => [
    `${encodeURIComponent(name)}=`,
    // A linked value is percent-encoded like a secret: the value a replay gets back may hold "&" or "+".
    (refAt('query', index) && { ...refAt('query', index), encoded: true }) ?? (secretAt('query', index) ? { secret: secretAt('query', index) } : encodeURIComponent(value)),
  ]);
  return mergeStrings([...joinParts(segments, '/'), ...(params.length > 0 ? ['?', ...joinParts(params, '&')] : [])]);
}

function planBody(step, stepLinks, secretAt) {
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
function fieldVariable(keys) {
  const name = secretName(keys.join('_').replace(/([a-z0-9])([A-Z])/g, '$1_$2')).replace(/^_+|_+$/g, '');
  return /^[A-Z]/.test(name) && !TAKEN_VARIABLE.test(name) ? name : `SECRET_${name}`;
}

const fieldKey = (stepIndex, where, at) => `${stepIndex}:${where}:${pathKey(at)}`;

/**
 * The query parameters, JSON body fields and form fields that hold a secret: a non-empty string
 * under a secret-looking name. A linked value is never one, because it comes from an earlier response.
 * `name` is built from the nearest secret-looking key outwards: { tokens: { access } } -> TOKENS_ACCESS,
 * and the form field user[password] -> PASSWORD.
 */
export function secretFields(steps, links) {
  return steps.flatMap((step, index) => {
    const isLinked = (where, at) => links.some((link) => link.toStep === index && link.where === where && pathKey(link.at) === pathKey(at));
    const fromQuery = [...new URL(step.url).searchParams].map(([name, value], at) => ({ where: 'query', at, keys: [name], value }));
    const fromBody = leaves(parseJson(step.body)).map(({ value, path }) => ({ where: 'body', at: path, keys: path.filter((key) => typeof key === 'string'), value }));
    const fromForm = (formFields(step)?.fields ?? []).map(({ name, value }, at) => ({ where: 'form', at, keys: name.split(/[[\]]+/).filter(Boolean), value }));
    return [...fromQuery, ...fromBody, ...fromForm].flatMap(({ where, at, keys, value }) => {
      const from = keys.findLastIndex((key) => SECRET_FIELD.test(key));
      if (from === -1 || typeof value !== 'string' || value === '' || isLinked(where, at)) return [];
      return [{ key: fieldKey(index, where, at), name: fieldVariable(keys.slice(from)), value }];
    });
  });
}

// One variable per (name, value): the same secret sent twice shares a variable, and a different
// value under a taken name gets NAME_2, NAME_3... so a replay never sends the wrong one.
function nameSecrets(headerSecrets, fields) {
  const values = new Map(headerSecrets.map(({ name, value }) => [name, value]));
  const variables = new Map();
  for (const { key, name, value } of fields) {
    let variable = name;
    for (let suffix = 2; values.has(variable) && values.get(variable) !== value; suffix += 1) variable = `${name}_${suffix}`;
    values.set(variable, value);
    variables.set(key, variable);
  }
  return { secrets: [...values].map(([name, value]) => ({ name, value })), variables };
}

function buildPlan(steps, links) {
  const origins = [...new Set(steps.map((step) => new URL(step.url).origin))];
  const bases = origins.map((origin, index) => ({ name: index === 0 ? 'BASE_URL' : `BASE_URL_${index + 1}`, origin }));
  const secretHeaders = steps.flatMap((step) => step.headers.filter(({ name }) => SECRET_HEADER.test(name)));
  // ponytail: one variable per secret header, holding the first recorded value. A token that
  // rotates between steps needs the step that issues it linked instead (header correlation).
  const headerSecrets = [...new Map(secretHeaders.toReversed().map(({ name, value }) => [secretName(name), value]))]
    .map(([name, value]) => ({ name, value }))
    .toReversed();
  const { secrets, variables } = nameSecrets(headerSecrets, secretFields(steps, links));

  const planned = steps.map((step, index) => {
    const stepLinks = links.filter((link) => link.toStep === index);
    const secretAt = (where, at) => variables.get(fieldKey(index, where, at));
    return {
      name: stepName(step, index, stepLinks),
      method: step.method,
      base: bases.find(({ origin }) => origin === new URL(step.url).origin).name,
      url: urlParts(step, stepLinks, secretAt),
      headers: step.headers
        .filter(({ name }) => SECRET_HEADER.test(name) || KEPT_HEADER.test(name))
        .map(({ name, value }) => (SECRET_HEADER.test(name) ? { name, secret: secretName(name) } : { name, value })),
      body: planBody(step, stepLinks, secretAt),
    };
  });
  // A secret in a URL must be percent-encoded, and the URL must then stay out of error messages.
  const hasUrlSecret = planned.some((step) => step.url.some((part) => part.secret !== undefined));
  // Every value put into a form-encoded body is percent-encoded, a linked one too: the replay's value may hold "+" or "&".
  const fillsForm = planned.some((step) => step.body?.encoded === true);
  const fillsQuery = planned.some((step) => step.url.some((part) => part.encoded === true));
  return { bases, secrets, steps: planned, hasUrlSecret, needsUrlencode: hasUrlSecret || fillsForm || fillsQuery };
}

const stepRefs = (step) => [...step.url, ...(step.body?.parts ?? []), ...(step.body?.refs?.values() ?? [])].filter((part) => part.path !== undefined);

// ---------- TypeScript ----------

const jsAccess = (path) =>
  path.map((key) => (typeof key === 'number' ? `[${key}]` : JS_IDENTIFIER.test(key) ? `.${key}` : `[${JSON.stringify(key)}]`)).join('');

const jsKey = (key) => (JS_IDENTIFIER.test(key) ? key : JSON.stringify(key));

function tsRef(ref, plan) {
  const expression = `${plan.steps[ref.step].name}${jsAccess(ref.path)}`;
  if (ref.cast === 'number') return `Number(${expression})`;
  if (ref.cast === 'string') return `String(${expression})`;
  return expression;
}

function tsValue(value, path, body, plan) {
  const ref = body.refs.get(pathKey(path));
  if (ref) return tsRef(ref, plan);
  if (body.secrets.has(pathKey(path))) return body.secrets.get(pathKey(path));
  if (Array.isArray(value)) return `[${value.map((item, index) => tsValue(item, [...path, index], body, plan)).join(', ')}]`;
  if (value !== null && typeof value === 'object') {
    const fields = Object.entries(value).map(([key, item]) => `${jsKey(key)}: ${tsValue(item, [...path, key], body, plan)}`);
    return fields.length > 0 ? `{ ${fields.join(', ')} }` : '{}';
  }
  return JSON.stringify(value);
}

const escapeTemplate = (text) => text.replace(/[\\`]|\$\{/g, '\\$&');

// A form or multipart body as a template literal. Line ends are written as \r\n: a real one in a template literal becomes \n.
function tsParts(body, plan) {
  const text = body.parts.map((part) => {
    if (typeof part === 'string') return JSON.stringify(part).slice(1, -1).replace(/`|\$\{/g, '\\$&');
    const value = part.secret ?? tsRef(part, plan);
    return `\${${body.encoded ? `encodeURIComponent(${value})` : value}}`;
  });
  return `\`${text.join('')}\``;
}

function label(step, plan) {
  const path = step.url.map((part) => (typeof part === 'string' ? part : `{${part.secret ?? `${plan.steps[part.step].name}${jsAccess(part.path)}`}}`));
  return `${step.method} ${path.join('')}`;
}

function tsStep(step, index, plan) {
  const url = step.url
    .map((part) => {
      if (typeof part === 'string') return escapeTemplate(part);
      const value = part.secret ?? tsRef(part, plan);
      return `\${${part.secret || part.encoded ? `encodeURIComponent(${value})` : value}}`;
    })
    .join('');
  const headers = step.headers.map(({ name, value, secret }) => `${jsKey(name)}: ${secret ?? JSON.stringify(value)}`);
  const bodyText = (body) => (body.raw !== undefined ? JSON.stringify(body.raw) : body.parts ? tsParts(body, plan) : tsValue(body.json, [], body, plan));
  const body = step.body === null ? [] : [bodyText(step.body)];
  const args = [JSON.stringify(step.method), `\`\${${step.base}}${url}\``, headers.length > 0 ? `{ ${headers.join(', ')} }` : '{}', ...body];
  return [`  // ${index + 1}. ${label(step, plan)}`, `  const ${step.name} = await call(${args.join(', ')});`];
}

/** A TypeScript script exporting `runChain()`. With `redact` (the default) the values of secret headers, query parameters, JSON body fields and form fields are left out. */
export function generateTypeScript(steps, links, { redact = true } = {}) {
  if (steps.length === 0) return `// ${EMPTY}\n`;
  const plan = buildPlan(steps, links);
  const secretNames = plan.secrets.map(({ name }) => name);
  const usage = `${redact ? secretNames.map((name) => `${name}='...' `).join('') : ''}node chain.ts`;
  return [
    `// Generated by Network Chain Recorder: replays ${steps.length} recorded request${steps.length === 1 ? '' : 's'}.`,
    '// Values returned by earlier steps are passed to later steps instead of being hard-coded.',
    `// Run with Node 23.6 or newer:  ${usage}`,
    'declare const process: { env: Record<string, string | undefined>; exitCode?: number };',
    '',
    ...plan.bases.map(({ name, origin }) => `const ${name} = process.env.${name} ?? ${JSON.stringify(origin)};`),
    ...plan.secrets.map(({ name, value }) => `const ${name} = process.env.${name} ?? ${redact ? `missing(${JSON.stringify(name)})` : JSON.stringify(value)};`),
    '',
    ...(redact && plan.secrets.length > 0
      ? ['function missing(name: string): never {', '  throw new Error(`Set the ${name} environment variable (its recorded value was redacted).`);', '}', '']
      : []),
    '// Sends one request and returns the parsed response. Throws on an HTTP error so the chain stops there.',
    'async function call(method: string, url: string, headers: Record<string, string>, body?: unknown): Promise<any> {',
    "  const payload = body === undefined || typeof body === 'string' ? body : JSON.stringify(body);",
    '  const response = await fetch(url, { method, headers, body: payload });',
    '  const text = await response.text();',
    `  if (!response.ok) throw new Error(\`\${method} \${${plan.hasUrlSecret ? "url.split('?')[0]" : 'url'}} failed with \${response.status}: \${text}\`);`,
    '  try {',
    '    return JSON.parse(text);',
    '  } catch {',
    '    return text;',
    '  }',
    '}',
    '',
    'export async function runChain() {',
    ...plan.steps.flatMap((step, index) => tsStep(step, index, plan)),
    `  return { ${plan.steps.map(({ name }) => name).join(', ')} };`,
    '}',
    '',
    '// Runs the chain when this file is executed. Delete this block to import runChain() from other code.',
    'runChain().then(',
    '  (results) => console.log(JSON.stringify(results, null, 2)),',
    '  (error) => {',
    '    console.error(error);',
    '    process.exitCode = 1;',
    '  },',
    ');',
    '',
  ].join('\n');
}

// ---------- bash ----------

const shellQuote = (text) => `'${text.replaceAll("'", "'\\''")}'`;
const escapeDoubleQuoted = (text) => text.replace(/[\\"$`]/g, '\\$&');

// ponytail: names come from the JSON path, so "a-b" and "a_b" under one parent would collide.
const bashVar = (ref) => `R${ref.step + 1}_${ref.path.join('_').toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`;

function jqPath(path) {
  const text = path.map((key) => (typeof key === 'string' && JQ_IDENTIFIER.test(key) ? `.${key}` : `[${JSON.stringify(key)}]`)).join('');
  return text.startsWith('.') ? text : `.${text}`;
}

// The body with every linked value and secret blanked, so no recorded id or secret is left in the script.
function blank(value, path, filled) {
  if (filled.has(pathKey(path))) return null;
  if (Array.isArray(value)) return value.map((item, index) => blank(item, [...path, index], filled));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, blank(item, [...path, key], filled)]));
  }
  return value;
}

function bashBody(body) {
  if (body === null) return { setup: [], arg: [] };
  if (body.raw !== undefined) return { setup: [], arg: [`--data-raw ${shellQuote(body.raw)}`] };
  if (body.parts) {
    const text = body.parts.map((part) => {
      if (typeof part === 'string') return escapeDoubleQuoted(part);
      const variable = `\${${part.secret ?? bashVar(part)}}`;
      return body.encoded ? `$(urlencode "${variable}")` : variable;
    });
    return { setup: [], arg: [`--data-raw "${text.join('')}"`] };
  }
  // Each value jq puts into the body: linked values first, then secrets.
  const filled = new Map([
    ...[...body.refs].map(([key, ref]) => [key, { variable: bashVar(ref), asNumber: ref.asNumber }]),
    ...[...body.secrets].map(([key, variable]) => [key, { variable, asNumber: false }]),
  ]);
  const template = shellQuote(JSON.stringify(blank(body.json, [], filled)));
  if (filled.size === 0) return { setup: [], arg: [`--data-raw ${template}`] };
  const values = [...filled];
  const args = values.map(([, { variable }], index) => `--arg v${index + 1} "$${variable}"`);
  const filter = values.map(([key, { asNumber }], index) => `setpath(${key}; ${asNumber ? `($v${index + 1}|tonumber)` : `$v${index + 1}`})`);
  return { setup: [`BODY=$(jq -c ${args.join(' ')} ${shellQuote(filter.join(' | '))} <<<${template})`], arg: ['--data-raw "$BODY"'] };
}

function bashStep(step, index, plan, extracted) {
  const url = step.url
    .map((part) => {
      if (typeof part === 'string') return escapeDoubleQuoted(part);
      if (part.secret) return `$(urlencode "$${part.secret}")`;
      return part.encoded ? `$(urlencode "\${${bashVar(part)}}")` : `\${${bashVar(part)}}`;
    })
    .join('');
  const headers = step.headers.map(({ name, value, secret }) =>
    secret ? `-H "${escapeDoubleQuoted(name)}: $${secret}"` : `-H ${shellQuote(`${name}: ${value}`)}`);
  const body = bashBody(step.body);
  const curlArgs = [`-X ${step.method} "\${${step.base}}${url}"`, ...headers, ...body.arg];
  return [
    '',
    `echo ${shellQuote(`${index + 1}. ${label(step, plan)}`)} >&2`,
    ...body.setup,
    `R${index + 1}=$(call ${curlArgs.join(' \\\n  ')})`,
    ...extracted.map((ref) => `${bashVar(ref)}=$(jq -er ${shellQuote(jqPath(ref.path))} <<<"$R${index + 1}")`),
  ];
}

/** A bash script using curl and jq. With `redact` (the default) the values of secret headers, query parameters, JSON body fields and form fields are left out. */
export function generateBash(steps, links, { redact = true } = {}) {
  if (steps.length === 0) return `# ${EMPTY}\n`;
  const plan = buildPlan(steps, links);
  const refs = [...new Map(plan.steps.flatMap(stepRefs).map((ref) => [bashVar(ref), ref])).values()];
  return [
    '#!/usr/bin/env bash',
    `# Generated by Network Chain Recorder: replays ${steps.length} recorded request${steps.length === 1 ? '' : 's'}.`,
    '# Values returned by earlier steps are passed to later steps instead of being hard-coded.',
    '# Needs curl 7.76 or newer and jq.',
    'set -euo pipefail',
    '',
    ...plan.bases.map(({ name, origin }) => `${name}=\${${name}:-${shellQuote(origin)}}`),
    ...plan.secrets.map(({ name, value }) =>
      redact ? `${name}=\${${name}:?Set ${name} (its recorded value was redacted)}` : `${name}=\${${name}:-${shellQuote(value)}}`),
    '',
    '# Sends one request and prints the response body. Stops the script on an HTTP error.',
    'call() {',
    '  local out',
    '  out=$(curl -sS --fail-with-body "$@") || { echo "Request failed: $out" >&2; exit 1; }',
    "  printf '%s\\n' \"$out\"",
    '}',
    ...(plan.needsUrlencode ? ['', '# Percent-encodes a value for use in a URL.', "urlencode() { jq -rn --arg v \"$1\" '$v|@uri'; }"] : []),
    ...plan.steps.flatMap((step, index) => bashStep(step, index, plan, refs.filter((ref) => ref.step === index))),
    '',
    `printf '%s\\n' "$R${plan.steps.length}"`,
    '',
  ].join('\n');
}

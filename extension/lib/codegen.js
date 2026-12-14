// Pure: turns steps + links (from correlate.js) into a TypeScript or bash script.
import { isIdLike, parseJson } from './correlate.js';

const SECRET_HEADER = /^(authorization|cookie|x-.*(token|key|secret|auth|csrf).*)$/i;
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

// The URL after the origin as a list of literal strings and refs.
function urlParts(step, stepLinks) {
  const url = new URL(step.url);
  const refAt = (where, at) => {
    const link = stepLinks.find((candidate) => candidate.where === where && candidate.at === at);
    return link ? toRef(link) : null;
  };
  const segments = url.pathname.split('/').map((segment, index) => [refAt('path', index) ?? segment]);
  const params = [...url.searchParams].map(([name, value], index) => [
    `${encodeURIComponent(name)}=`,
    refAt('query', index) ?? encodeURIComponent(value),
  ]);
  return mergeStrings([...joinParts(segments, '/'), ...(params.length > 0 ? ['?', ...joinParts(params, '&')] : [])]);
}

function planBody(step, stepLinks) {
  if (step.body === null || step.body === '') return null;
  const json = parseJson(step.body);
  if (json === null || typeof json !== 'object') return { raw: step.body };
  const refs = new Map(stepLinks.filter((link) => link.where === 'body').map((link) => [pathKey(link.at), toRef(link)]));
  return { json, refs };
}

function stepName(step, index, stepLinks) {
  const linked = new Set(stepLinks.filter((link) => link.where === 'path').map((link) => link.at));
  const segments = new URL(step.url).pathname.split('/');
  const word = segments.findLast((segment, at) => segment !== '' && !linked.has(at) && !isIdLike(segment)) ?? '';
  const camel = word.replace(/[^A-Za-z0-9]+(.)?/g, (_, next) => (next ? next.toUpperCase() : '')).replace(/^[^A-Za-z]+/, '');
  return camel === '' ? `step${index + 1}` : `${camel[0].toLowerCase()}${camel.slice(1)}${index + 1}`;
}

const secretName = (header) => header.toUpperCase().replace(/[^A-Z0-9]+/g, '_');

function buildPlan(steps, links) {
  const origins = [...new Set(steps.map((step) => new URL(step.url).origin))];
  const bases = origins.map((origin, index) => ({ name: index === 0 ? 'BASE_URL' : `BASE_URL_${index + 1}`, origin }));
  const secretHeaders = steps.flatMap((step) => step.headers.filter(({ name }) => SECRET_HEADER.test(name)));
  // ponytail: one variable per secret header, holding the first recorded value. A token that
  // rotates between steps needs the step that issues it linked instead (header correlation).
  const secrets = [...new Map(secretHeaders.toReversed().map(({ name, value }) => [secretName(name), value]))]
    .map(([name, value]) => ({ name, value }))
    .toReversed();

  const planned = steps.map((step, index) => {
    const stepLinks = links.filter((link) => link.toStep === index);
    return {
      name: stepName(step, index, stepLinks),
      method: step.method,
      base: bases.find(({ origin }) => origin === new URL(step.url).origin).name,
      url: urlParts(step, stepLinks),
      headers: step.headers
        .filter(({ name }) => SECRET_HEADER.test(name) || KEPT_HEADER.test(name))
        .map(({ name, value }) => (SECRET_HEADER.test(name) ? { name, secret: secretName(name) } : { name, value })),
      body: planBody(step, stepLinks),
    };
  });
  return { bases, secrets, steps: planned };
}

const stepRefs = (step) => [...step.url.filter((part) => typeof part !== 'string'), ...(step.body?.refs?.values() ?? [])];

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

function tsValue(value, path, refs, plan) {
  const ref = refs.get(pathKey(path));
  if (ref) return tsRef(ref, plan);
  if (Array.isArray(value)) return `[${value.map((item, index) => tsValue(item, [...path, index], refs, plan)).join(', ')}]`;
  if (value !== null && typeof value === 'object') {
    const fields = Object.entries(value).map(([key, item]) => `${jsKey(key)}: ${tsValue(item, [...path, key], refs, plan)}`);
    return fields.length > 0 ? `{ ${fields.join(', ')} }` : '{}';
  }
  return JSON.stringify(value);
}

const escapeTemplate = (text) => text.replace(/[\\`]|\$\{/g, '\\$&');

function label(step, plan) {
  const path = step.url.map((part) => (typeof part === 'string' ? part : `{${plan.steps[part.step].name}${jsAccess(part.path)}}`));
  return `${step.method} ${path.join('')}`;
}

function tsStep(step, index, plan) {
  const url = step.url.map((part) => (typeof part === 'string' ? escapeTemplate(part) : `\${${tsRef(part, plan)}}`)).join('');
  const headers = step.headers.map(({ name, value, secret }) => `${jsKey(name)}: ${secret ?? JSON.stringify(value)}`);
  const body = step.body === null ? [] : [step.body.raw !== undefined ? JSON.stringify(step.body.raw) : tsValue(step.body.json, [], step.body.refs, plan)];
  const args = [JSON.stringify(step.method), `\`\${${step.base}}${url}\``, headers.length > 0 ? `{ ${headers.join(', ')} }` : '{}', ...body];
  return [`  // ${index + 1}. ${label(step, plan)}`, `  const ${step.name} = await call(${args.join(', ')});`];
}

/** A TypeScript script exporting `runChain()`. With `redact` (the default) secret header values are left out. */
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
    '  if (!response.ok) throw new Error(`${method} ${url} failed with ${response.status}: ${text}`);',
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

// The body with every linked value blanked, so no recorded id is left in the script.
function blankRefs(value, path, refs) {
  if (refs.has(pathKey(path))) return null;
  if (Array.isArray(value)) return value.map((item, index) => blankRefs(item, [...path, index], refs));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, blankRefs(item, [...path, key], refs)]));
  }
  return value;
}

function bashBody(body) {
  if (body === null) return { setup: [], arg: [] };
  if (body.raw !== undefined) return { setup: [], arg: [`--data-raw ${shellQuote(body.raw)}`] };
  const template = shellQuote(JSON.stringify(blankRefs(body.json, [], body.refs)));
  if (body.refs.size === 0) return { setup: [], arg: [`--data-raw ${template}`] };
  const refs = [...body.refs];
  const args = refs.map(([, ref], index) => `--arg v${index + 1} "$${bashVar(ref)}"`);
  const filter = refs.map(([key, ref], index) => `setpath(${key}; ${ref.asNumber ? `($v${index + 1}|tonumber)` : `$v${index + 1}`})`);
  return { setup: [`BODY=$(jq -c ${args.join(' ')} ${shellQuote(filter.join(' | '))} <<<${template})`], arg: ['--data-raw "$BODY"'] };
}

function bashStep(step, index, plan, extracted) {
  const url = step.url.map((part) => (typeof part === 'string' ? escapeDoubleQuoted(part) : `\${${bashVar(part)}}`)).join('');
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

/** A bash script using curl and jq. With `redact` (the default) secret header values are left out. */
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
    ...plan.steps.flatMap((step, index) => bashStep(step, index, plan, refs.filter((ref) => ref.step === index))),
    '',
    `printf '%s\\n' "$R${plan.steps.length}"`,
    '',
  ].join('\n');
}

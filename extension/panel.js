// The DevTools panel: the only file (with devtools.js) that touches chrome.*.
// Recording stores raw HAR entries; everything shown is derived from them by the pure modules in lib/.
import { entryToStep, isApiEntry, parseOrigins, selectEntries } from './lib/har.js';
import { correlate, formFields } from './lib/correlate.js';
import { blockerAdvice, blockers, cookieNote, generateBash, generateTypeScript, hardCoded } from './lib/codegen.js';

const TICK_MS = 1000;
const MAX_VALUE_CHARS = 18;
const GENERATORS = { typescript: generateTypeScript, bash: generateBash };

const $ = (id) => document.getElementById(id);
const ui = {
  origins: $('origins'), seconds: $('seconds'), toggle: $('toggle'), clear: $('clear'), status: $('status'),
  steps: $('steps'), links: $('links'), unlinked: $('unlinked'), note: $('note'), redact: $('redact'), copy: $('copy'), copied: $('copied'), output: $('output'),
};

// All panel state. Replaced, never mutated in place.
let state = { entries: [], disabledLinks: new Set(), isRecording: false, stopAt: null, timer: null, error: '' };

function setState(patch) {
  state = { ...state, ...patch };
  render();
}

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

const shorten = (value) => (value.length > MAX_VALUE_CHARS ? `${value.slice(0, MAX_VALUE_CHARS)}…` : value);
const jsonPath = (path) => path.map((key) => (typeof key === 'number' ? `[${key}]` : `.${key}`)).join('');

function describeTarget({ toStep, where, at }, steps) {
  if (where === 'path') return `step ${toStep + 1} URL path`;
  if (where === 'query') return `step ${toStep + 1} query "${[...new URL(steps[toStep].url).searchParams.keys()][at]}"`;
  if (where === 'header') return `step ${toStep + 1} header "${steps[toStep].headers[at].name}"`;
  if (where === 'form') return `step ${toStep + 1} form field "${formFields(steps[toStep]).fields[at].name}"`;
  return `step ${toStep + 1} body ${jsonPath(at)}`;
}

// ---------- recording ----------

function onRequestFinished(request) {
  if (!isApiEntry(request)) return; // origins are applied when rendering, so the filter can be changed afterwards
  request.getContent((text, encoding) => {
    const entry = {
      _resourceType: request._resourceType,
      startedDateTime: request.startedDateTime,
      request: request.request,
      response: { ...request.response, content: { ...request.response.content, text: text ?? undefined, encoding: encoding || undefined } },
    };
    setState({ entries: [...state.entries, entry] });
  });
}

function stopRecording() {
  if (!state.isRecording) return;
  chrome.devtools.network.onRequestFinished.removeListener(onRequestFinished);
  clearInterval(state.timer);
  setState({ isRecording: false, stopAt: null, timer: null });
}

function startRecording() {
  const text = ui.seconds.value.trim();
  const seconds = Number(text);
  if (text !== '' && !(Number.isFinite(seconds) && seconds > 0)) {
    setState({ error: 'The timer must be a number of seconds greater than 0, or empty for no timer.' });
    return;
  }
  chrome.devtools.network.onRequestFinished.addListener(onRequestFinished);
  const stopAt = text === '' ? null : Date.now() + seconds * 1000;
  const timer = setInterval(() => (stopAt !== null && Date.now() >= stopAt ? stopRecording() : render()), TICK_MS);
  setState({ entries: [], disabledLinks: new Set(), isRecording: true, stopAt, timer, error: '' });
}

// ---------- rendering ----------

function statusText(count, leftOut, invalidOrigins) {
  if (state.error) return state.error;
  if (invalidOrigins.length > 0) return `Not a valid origin: ${invalidOrigins.join(', ')}. Use the form https://example.com`;
  const requests = `${count} request${count === 1 ? '' : 's'} kept${leftOut === 0 ? '' : `, ${leftOut} of them left out of the script`}`;
  if (!state.isRecording) return count === 0 ? 'Not recording. Press Start, then use the page.' : `Stopped. ${requests}.`;
  const left = state.stopAt === null ? '' : ` ${Math.max(0, Math.ceil((state.stopAt - Date.now()) / 1000))} s left.`;
  return `Recording…${left} ${requests}.`;
}

function removeEntry(entry) {
  // Link keys hold step numbers, which shift when a step goes, so the unticked set is reset.
  setState({ entries: state.entries.filter((candidate) => candidate !== entry), disabledLinks: new Set() });
}

function toggleLink(key, isEnabled) {
  const disabledLinks = new Set(state.disabledLinks);
  if (isEnabled) disabledLinks.delete(key);
  else disabledLinks.add(key);
  setState({ disabledLinks });
}

function render() {
  const { origins, invalid } = parseOrigins(ui.origins.value);
  const kept = selectEntries(state.entries, origins);
  const steps = kept.map(entryToStep);
  const { links, unlinked } = correlate(steps);
  const activeLinks = links.filter((link) => !state.disabledLinks.has(link.key));

  ui.toggle.textContent = state.isRecording ? 'Stop recording' : 'Start recording';
  ui.status.textContent = statusText(steps.length, steps.filter(({ leftOut }) => leftOut).length, invalid);
  ui.status.className = state.error || invalid.length > 0 ? 'error' : '';

  ui.steps.replaceChildren(...steps.map((step, index) => {
    const url = new URL(step.url);
    const request = [el('code', {}, `${step.method} ${url.pathname}${url.search}`), el('span', { className: step.status >= 400 ? 'error' : 'muted' }, ` → ${step.status}`)];
    // A step the script cannot replay is struck through, and the reason is written out: a strike-through alone is not read aloud.
    return el('li', { className: step.leftOut ? 'left-out' : '' },
      ...(step.leftOut ? [el('s', {}, ...request), el('span', {}, ` Left out of the script: ${step.leftOut}.`)] : request),
      el('button', { type: 'button', className: 'remove', title: 'Leave this request out of the script', ariaLabel: `Remove step ${index + 1}`, onclick: () => removeEntry(kept[index]) }, '×'));
  }));

  ui.links.replaceChildren(...(links.length === 0 ? [el('li', { className: 'muted' }, 'No links detected yet.')] : links.map((link) =>
    el('li', {}, el('label', { className: 'inline' },
      el('input', { type: 'checkbox', checked: !state.disabledLinks.has(link.key), onchange: (event) => toggleLink(link.key, event.target.checked) }),
      el('span', {}, `${describeTarget(link, steps)} ← step ${link.fromStep + 1} response `, el('code', {}, jsonPath(link.fromPath)), ` (recorded value ${shorten(link.value)})`))))));

  // A step that is sent needs a value only a left-out step returned: the script stops before its first request.
  const blocking = blockers(steps, activeLinks);
  ui.unlinked.replaceChildren(
    ...blocking.map((target) =>
      el('li', { className: 'error' }, `Cannot be replayed: ${describeTarget(target, steps)} = ${shorten(target.value)}. ${target.message} The script stops before it sends anything. ${blockerAdvice([target])}`)),
    ...hardCoded(unlinked, steps, activeLinks).map((target) =>
      el('li', { className: 'error' }, `Stays hard-coded: ${describeTarget(target, steps)} = ${shorten(target.value)}. No earlier recorded response returned it, so a replay reuses the old record.`)));

  ui.note.textContent = cookieNote(steps);

  const language = document.querySelector('input[name="language"]:checked').value;
  ui.output.value = GENERATORS[language](steps, activeLinks, { redact: ui.redact.checked });
}

function copyOutput() {
  // execCommand works in DevTools panels, where navigator.clipboard is often blocked.
  ui.output.select();
  ui.copied.textContent = document.execCommand('copy') ? 'Copied.' : 'Copy failed: select the text and press Ctrl/Cmd+C.';
}

ui.toggle.addEventListener('click', () => (state.isRecording ? stopRecording() : startRecording()));
ui.clear.addEventListener('click', () => setState({ entries: [], disabledLinks: new Set(), error: '' }));
ui.copy.addEventListener('click', copyOutput);
ui.origins.addEventListener('input', render);
ui.redact.addEventListener('change', render);
for (const radio of document.querySelectorAll('input[name="language"]')) radio.addEventListener('change', render);

// Prefill the origin filter with the inspected page's origin.
chrome.devtools.inspectedWindow.eval('location.origin', (origin) => {
  if (typeof origin === 'string' && origin.startsWith('http') && ui.origins.value === '') ui.origins.value = origin;
  render();
});
render();

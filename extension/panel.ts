// The DevTools panel: the only file (with devtools.ts) that touches chrome.*.
// Recording stores raw HAR entries; everything shown is derived from them by the pure modules in lib/.
import { actionNote, actionText, addEvents, callsByAction, withVariables } from './lib/actions.ts';
import { addEntry, hiddenOrigins, isApiEntry, originOf, parseOrigins } from './lib/har.ts';
import { expected, formFields, parseJson } from './lib/correlate.ts';
import { blockerAdvice, blockers, cookieNote, hardCoded, howToRun } from './lib/codegen.ts';
import { parseFields } from './lib/fields.ts';
import { childOf, itemAt } from './lib/browser-plan.ts';
import { recorderCall } from './lib/recorder.ts';
import { GENERATORS, browserTest, chainOf, fileName, fromHar, refusalTest, toHar } from './lib/recording.ts';
import { DEFAULT_STATUSES, KINDS, parseStatuses } from './lib/refusals.ts';

import type { RefusalTest } from './lib/refusal-test.ts';
import type { Choices, Entry, HowToRun, JsonPath, Link, RecordedAction, Recording, Step, Target } from './lib/types.ts';

const TICK_MS = 1000;
const RENDER_DELAY_MS = 100;
const CLICKS_MS = 100; // how often the clicks are fetched from the page
const LAST_CLICKS_TRIES = 100; // after Stop, while a page is still loading
const MAX_VALUE_CHARS = 18;
const DOWNLOAD_MS = 10_000; // how long the address of a download stays valid

/** The element of panel.html with this id, of this kind. Without it the panel cannot work, so it says at once which one is missing. */
function element<T extends HTMLElement>(id: string, kind: new () => T): T {
  const found = document.getElementById(id);
  if (found instanceof kind) return found;
  throw new Error(`panel.html has no ${kind.name} with the id "${id}".`);
}
const input = (id: string): HTMLInputElement => element(id, HTMLInputElement);
const button = (id: string): HTMLButtonElement => element(id, HTMLButtonElement);
const box = (id: string): HTMLElement => element(id, HTMLElement);
const ui = {
  clicks: input('clicks'), clicksNote: box('clicks-note'), origins: input('origins'), seconds: input('seconds'), toggle: button('toggle'), clear: button('clear'), status: box('status'), hidden: box('hidden'),
  save: button('save'), open: button('open'), file: input('file'), saved: box('saved'), redactNote: box('redact-note'), skipFields: input('skip-fields'), skipFieldsRow: box('skip-fields-row'),
  steps: box('steps'), links: box('links'), unlinked: box('unlinked'), note: box('note'), browserNote: box('browser-note'), redact: input('redact'), copy: button('copy'), copied: box('copied'), run: box('run'), output: element('output', HTMLTextAreaElement),
  refusalsRow: box('refusals-row'), openCalls: input('open-calls'), statusesError: box('statuses-error'), refusalNotes: box('refusal-notes'),
  statuses: { noSignIn: input('statuses-noSignIn'), noToken: input('statuses-noToken'), otherUser: input('statuses-otherUser') } satisfies Record<keyof typeof DEFAULT_STATUSES, HTMLInputElement>,
};

interface Message { text: string; isError: boolean }
type Timer = ReturnType<typeof setInterval>;
interface State {
  entries: Entry[];
  actions: RecordedAction[];
  disabledLinks: Set<string>;
  isCleaned: boolean;
  session: object;
  saved: Message;
  isRecording: boolean;
  hasRecorded: boolean;
  stopAt: number | null;
  timer: Timer | null;
  error: string;
  clicksFrom: number | null;
  clicksTimer: Timer | null;
  clicksError: string;
  isFinishing: boolean;
}

const NO_MESSAGE: Message = { text: '', isError: false };
const REPEATED_ROWS = 'A repeated row, such as one of two rooms with an "Add" button each, is found by the id of its record. The file keeps that id and nothing else of the row. When the row shows no id that an answer returned, the test can press in another row.';

// All panel state. Replaced, never mutated in place.
// `isCleaned` is set for an opened file whose secrets were removed. `session` is a new object for each recording and
// each opened file, so that a call of an earlier one that arrives late is not added. `saved` is what Save or Open said.
// `clicksFrom` is the time since which clicks are recorded, and the name the recorder in the page goes by; null without it.
// `isFinishing` is true after Stop until the last clicks are there. A file saved before that would miss them.
let state: State = {
  entries: [], actions: [], disabledLinks: new Set(), isCleaned: false, session: {}, saved: NO_MESSAGE, isRecording: false, hasRecorded: false, stopAt: null, timer: null, error: '',
  clicksFrom: null, clicksTimer: null, clicksError: '', isFinishing: false,
};

function setState(patch: Partial<State>): void {
  state = { ...state, ...patch };
  render();
}

// Calls arrive in bursts, and each render goes through the whole recording: one render serves a burst.
let pendingRender: ReturnType<typeof setTimeout> | null = null;
function renderSoon(): void {
  pendingRender ??= setTimeout(() => {
    pendingRender = null;
    render();
  }, RENDER_DELAY_MS);
}

function el<Tag extends keyof HTMLElementTagNameMap>(tag: Tag, props: Partial<HTMLElementTagNameMap[Tag]> = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[Tag] {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

const shorten = (value: string): string => (value.length > MAX_VALUE_CHARS ? `${value.slice(0, MAX_VALUE_CHARS)}…` : value);
const jsonPath = (path: JsonPath): string => path.map((key) => (typeof key === 'number' ? `[${key}]` : `.${key}`)).join('');

function describeTarget({ toStep, where, at }: Target, steps: Step[]): string {
  if (where === 'path') return `step ${toStep + 1} URL path`;
  if (where === 'query') return `step ${toStep + 1} query "${[...new URL(itemAt(steps, toStep).url).searchParams.keys()][at]}"`;
  if (where === 'header') return `step ${toStep + 1} header "${itemAt(itemAt(steps, toStep).headers, at).name}"`;
  if (where === 'form') return `step ${toStep + 1} form field "${itemAt(expected(formFields(itemAt(steps, toStep)) ?? undefined, 'a form body').fields, at).name}"`;
  return `step ${toStep + 1} body ${jsonPath(at)}`;
}

// ---------- recording ----------

function onRequestFinished(request: chrome.devtools.network.Request): void {
  if (!isApiEntry(request)) return; // origins are applied when rendering, so the filter can be changed afterwards
  const { session } = state;
  request.getContent((text, encoding) => {
    if (session !== state.session) return;
    const entry: Entry = {
      _resourceType: request._resourceType,
      startedDateTime: request.startedDateTime,
      time: request.time,
      request: request.request,
      response: { ...request.response, content: { ...request.response.content, text: text ?? undefined, encoding: encoding || undefined } },
    };
    state = { ...state, entries: addEntry(state.entries, entry) };
    renderSoon();
  });
}

// One small `eval` puts the recorder into the page when it is not there, and returns the new events. That alone survives
// page loads. While a page is loading Chrome holds every `eval` and then fails it: the next one gets the events.
// Only a recording with clicks fetches them, so `clicksFrom` is a time here.
function fetchClicks({ clicksFrom = state.clicksFrom, isLast = false, tries = 1 }: { clicksFrom?: number | null; isLast?: boolean; tries?: number } = {}): void {
  chrome.devtools.inspectedWindow.eval<unknown>(recorderCall({ startedAt: expected(clicksFrom ?? undefined, 'the time the clicks are recorded since'), isLast }), (events, failure) => {
    const isOurs = clicksFrom === state.clicksFrom;
    if (isOurs) addClicks(Array.isArray(events) ? events : [], failure?.isException ? expected(String(failure.value).split('\n')[0], 'a line') : '');
    if (!isLast) return;
    // Nothing may stay behind in the page, so the last one has to arrive. A new recording cleans up by itself.
    if (failure?.isError && tries < LAST_CLICKS_TRIES && !state.isRecording) setTimeout(fetchClicks, CLICKS_MS, { clicksFrom, isLast, tries: tries + 1 });
    else if (isOurs) setState({ isFinishing: false });
  });
}

// What the page gave back. Any page can give anything: addEvents() keeps only what is an event.
function addClicks(events: unknown[], clicksError: string): void {
  if (events.length === 0 && clicksError === state.clicksError) return;
  state = { ...state, actions: addEvents(state.actions, events), clicksError };
  renderSoon();
}

function stopRecording(): void {
  if (!state.isRecording) return;
  chrome.devtools.network.onRequestFinished.removeListener(onRequestFinished);
  clearInterval(state.timer ?? undefined);
  clearInterval(state.clicksTimer ?? undefined);
  const isFinishing = state.clicksFrom !== null;
  setState({ isRecording: false, stopAt: null, timer: null, clicksTimer: null, isFinishing });
  if (isFinishing) fetchClicks({ isLast: true });
}

function startRecording(): void {
  const text = ui.seconds.value.trim();
  const seconds = Number(text);
  if (text !== '' && !(Number.isFinite(seconds) && seconds > 0)) {
    setState({ error: 'The timer must be a number of seconds greater than 0, or empty for no timer.' });
    return;
  }
  chrome.devtools.network.onRequestFinished.addListener(onRequestFinished);
  const stopAt = text === '' ? null : Date.now() + seconds * 1000;
  const timer = setInterval(() => (stopAt !== null && Date.now() >= stopAt ? stopRecording() : render()), TICK_MS);
  const clicksTimer = ui.clicks.checked ? setInterval(fetchClicks, CLICKS_MS) : null;
  setState({
    entries: [], actions: [], disabledLinks: new Set(), isCleaned: false, session: {}, saved: NO_MESSAGE, isRecording: true, hasRecorded: true, stopAt, timer, error: '',
    clicksFrom: ui.clicks.checked ? Date.now() : null, clicksTimer, clicksError: '', isFinishing: false,
  });
  if (ui.clicks.checked) fetchClicks();
}

// While recording, the list starts again on the page that is open now.
function clearRecording(): void {
  const clicksFrom = state.isRecording && state.clicksFrom !== null ? Date.now() : null;
  setState({ entries: [], actions: [], disabledLinks: new Set(), isCleaned: false, saved: NO_MESSAGE, hasRecorded: false, error: '', clicksFrom, clicksError: '', isFinishing: false });
}

// ---------- saving and opening ----------

// The choices for the refusal test. An empty box means the statuses that it shows.
const currentRefusals = (): Choices => ({
  statuses: Object.fromEntries(KINDS.map(({ id }): [string, number[]] => [id, parseStatuses(ui.statuses[id].value).statuses]).filter(([, statuses]) => statuses.length > 0)),
  openCalls: parseFields(ui.openCalls.value),
});

const currentRecording = (): Recording => ({
  entries: state.entries, origins: parseOrigins(ui.origins.value).origins, untickedLinks: [...state.disabledLinks], skipFields: parseFields(ui.skipFields.value),
  refusals: currentRefusals(), actions: state.actions, isCleaned: state.isCleaned,
});

function savedMessage(name: string, count: number, { removed, isSameScript }: { removed: number; isSameScript: boolean }): Message {
  const done = state.actions.length;
  const start = `Saved ${requestCount(count)}${done === 0 ? '' : ` and ${done} action${done === 1 ? '' : 's'}`} as ${name}.`;
  if (!state.isCleaned && !ui.redact.checked) return { text: `${start} This file holds your password, cookies and tokens. Do not share it.`, isError: true };
  const secrets = state.isCleaned ? 'Its secrets were removed before.' : `${removed} secret${removed === 1 ? ' was' : 's were'} removed.`;
  const text = `${start} ${secrets} Names, email addresses and other values are still in it.`;
  return isSameScript ? { text, isError: false } : { text: `${text} A step sends a removed secret as it was recorded. Scripts made from this file will send a stand-in there.`, isError: true };
}

// A plain download link needs no permission. showSaveFilePicker is refused in a DevTools panel.
function download(name: string, text: string): void {
  const href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  el('a', { href, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(href), DOWNLOAD_MS);
}

// What a caught error says, as `${error.message}` read it. All that is thrown here is an Error, which the compiler cannot know.
const messageOf = (error: unknown): string => `${typeof error === 'object' && error !== null && 'message' in error ? error.message : undefined}`;

function saveRecording(): void {
  try {
    const recording = currentRecording();
    const name = fileName(recording);
    const har = toHar(recording, { version: chrome.runtime.getManifest().version, redact: ui.redact.checked });
    download(name, har.text);
    setState({ saved: savedMessage(name, chainOf(recording).steps.length, har) });
  } catch (error) {
    setState({ saved: { text: `Could not save the recording: ${messageOf(error)}`, isError: true } });
  }
}

async function openRecording(): Promise<void> {
  const [file] = expected(ui.file.files ?? undefined, 'the files of a file field');
  if (!file) return;
  try {
    const { entries, origins, untickedLinks, skipFields, refusals, actions, isCleaned } = fromHar(await file.text());
    ui.origins.value = origins.join(', ');
    ui.skipFields.value = skipFields.join(', ');
    ui.openCalls.value = refusals.openCalls.join(', ');
    for (const { id } of KINDS) ui.statuses[id].value = (refusals.statuses[id] ?? []).join(', ');
    setState({ entries, actions, disabledLinks: new Set(untickedLinks), isCleaned, session: {}, hasRecorded: true, error: '', clicksFrom: null, clicksError: '', isFinishing: false, saved: { text: `Opened ${file.name}.`, isError: false } });
  } catch (error) {
    setState({ saved: { text: `Could not open ${file.name}: ${messageOf(error)}`, isError: true } });
  }
  ui.file.value = ''; // or choosing the same file again would not be noticed
}

// ---------- rendering ----------

const requestCount = (count: number, word = ''): string => `${count} ${word}request${count === 1 ? '' : 's'}`;

function statusText(count: number, leftOut: number, hiddenCount: number, invalidOrigins: string[]): string {
  if (state.error) return state.error;
  if (invalidOrigins.length > 0) return `Not a valid origin: ${invalidOrigins.join(', ')}. Use the form https://example.com`;
  const requests = `${requestCount(count)} kept${leftOut === 0 ? '' : `, ${leftOut} of them left out of the script`}${hiddenCount === 0 ? '' : `, ${hiddenCount} hidden by "Origins to keep"`}`;
  if (!state.isRecording && !state.hasRecorded) return 'Not recording. Press Start, then use the page.';
  if (!state.isRecording) return `Stopped. ${requests}.${count + hiddenCount === 0 ? ' Only fetch and XHR calls are recorded.' : ''}`;
  const left = state.stopAt === null ? '' : ` ${Math.max(0, Math.ceil((state.stopAt - Date.now()) / 1000))} s left.`;
  return `Recording…${left} ${requests}.`;
}

function removeEntry(entry: Entry): void {
  // Link keys hold step numbers, which shift when a step goes, so the unticked set is reset.
  setState({ entries: state.entries.filter((candidate) => candidate !== entry), disabledLinks: new Set() });
}

const removeAction = (index: number): void => setState({ actions: state.actions.toSpliced(index, 1) });

// Adds an address to the filter. The calls are already recorded, so they show at once.
function keepOrigin(origin: string): void {
  ui.origins.value = [ui.origins.value.trim().replace(/,$/, ''), origin].join(', ');
  render();
}

// What a request is, in words. With several addresses the path alone does not say where it went, and in
// GraphQL every path is the same, so the operation is named.
function requestText({ method, url, body }: Step, isOneAddress: boolean): string {
  const { origin, pathname, search } = new URL(url);
  const operation = childOf(parseJson(body), 'operationName');
  return `${method} ${isOneAddress ? '' : origin}${pathname}${search}${typeof operation === 'string' ? ` ${operation}` : ''}`;
}

function toggleLink(key: string, isEnabled: boolean): void {
  const disabledLinks = new Set(state.disabledLinks);
  if (isEnabled) disabledLinks.delete(key);
  else disabledLinks.add(key);
  setState({ disabledLinks });
}

const removeButton = (title: string, ariaLabel: string, onclick: () => void): HTMLButtonElement => el('button', { type: 'button', className: 'remove', title, ariaLabel, onclick }, '×');

function stepItem(step: Step, index: number, entry: Entry, isOneAddress: boolean): HTMLLIElement {
  const request = [el('code', {}, requestText(step, isOneAddress)), el('span', { className: step.status >= 400 ? 'error' : 'muted' }, ` → ${step.status}`)];
  // A step the script cannot replay is struck through, and the reason is written out: a strike-through alone is not read aloud.
  return el('li', { className: step.leftOut ? 'left-out' : '' },
    ...(step.leftOut ? [el('s', {}, ...request), el('span', {}, ` Left out of the script: ${step.leftOut}.`)] : request),
    ...(step.bodyLost && !step.leftOut ? [el('span', {}, ' Chrome did not deliver its response body, so no later step can take a value from it.')] : []),
    removeButton('Leave this request out of the script', `Remove step ${index + 1}`, () => removeEntry(entry)));
}

// An action with the calls it made in a list of its own, which goes on with the numbers of the steps.
function actionItem(actions: RecordedAction[], index: number, firstStep: number | undefined, calls: HTMLLIElement[]): HTMLLIElement {
  const text = actionText(itemAt(actions, index));
  const note = actionNote(actions, index);
  return el('li', { className: 'action' },
    el('span', { className: itemAt(actions, index).kind === 'frame' ? 'what error' : 'what' }, text),
    ...(note === '' ? [] : [' ', el('span', { className: 'note muted' }, note)]),
    removeButton('Remove this action from the list', `Remove: ${text}`, () => removeAction(index)),
    ...(calls.length === 0 ? [] : [el('ol', { start: expected(firstStep, 'the number of the first call') + 1 }, ...calls)]));
}

const callCount = (count: number): string => `${count} call${count === 1 ? '' : 's'}`;

// What the refusal test sends, and what it cannot test, one line each.
function refusalLines({ run, calls, notes, noSignIn, summary, second }: RefusalTest): string[] {
  const count = (mark: string): number => calls.filter(({ kind }) => kind === mark).length;
  const sent: [number, string][] = [[count('no sign-in'), 'without sign-in'], [count('no CSRF token'), 'without the CSRF token'], [second.calls, 'as another user, with the account in QADADDY_EMAIL_2 and QADADDY_PASSWORD_2']];
  const missing = noSignIn === '' ? [] : [noSignIn];
  if (run === null) return [...missing, ...notes.map((note) => `Not tested: ${note}`)];
  return [
    ...missing,
    `Sends ${sent.filter(([number]) => number > 0).map(([number, how]) => `${callCount(number)} ${how}`).join(', ')}. One that is not refused does its work: use a test system only, with accounts made for testing.`,
    summary,
    ...(second.reason === '' ? [] : [`Not tested as another user: ${second.reason}`]), ...notes.map((note) => `Not tested: ${note}`),
  ];
}

function renderRefusals(script: RefusalTest | null): void {
  ui.refusalsRow.hidden = script === null;
  const invalid = KINDS.flatMap(({ id }) => parseStatuses(ui.statuses[id].value).invalid);
  ui.statusesError.textContent = invalid.length === 0 ? '' : `Not the status of a refusal: ${invalid.join(', ')}. 2xx, 400, 408, 422, 429 and 5xx never count as one.`;
  ui.refusalNotes.replaceChildren(...(script === null ? [] : refusalLines(script)).map((line) => el('li', {}, line)));
}

// The output that is chosen: the value of the radio button that is checked. Without one, reading it fails as before.
function chosenLanguage(): string {
  const chosen = document.querySelector('input[name="language"]:checked');
  if (chosen instanceof HTMLInputElement) return chosen.value;
  throw new TypeError('No output is chosen.');
}

// The script of a plain generator. A value of panel.html that names none fails as calling it did before.
const isGenerated = (language: string): language is keyof typeof GENERATORS => Object.hasOwn(GENERATORS, language);
function generated(language: string, steps: Step[], links: Link[], options: { redact: boolean; skipFields: string[] }): { text: string; run: HowToRun | null; note: string } {
  if (!isGenerated(language)) throw new TypeError(`No output is called ${language}.`);
  return { text: GENERATORS[language](steps, links, options), run: howToRun(language, steps, links, options), note: cookieNote(steps) };
}

function render(): void {
  const { origins, invalid } = parseOrigins(ui.origins.value);
  const recording = currentRecording();
  const { kept, steps, links, activeLinks, unlinked } = chainOf(recording);

  const hidden = hiddenOrigins(state.entries, origins);
  const isOneAddress = new Set(steps.map(({ url }) => originOf(url))).size === 1;

  ui.toggle.textContent = state.isRecording ? 'Stop recording' : 'Start recording';
  ui.status.textContent = statusText(steps.length, steps.filter(({ leftOut }) => leftOut).length, hidden.reduce((sum, { count }) => sum + count, 0), invalid);
  ui.status.className = state.error || invalid.length > 0 ? 'error' : '';
  ui.clicks.disabled = state.isRecording;
  ui.clicksNote.textContent = state.clicksError === '' ? '' : `Clicks on this page are not recorded: ${state.clicksError}`;
  ui.save.disabled = state.isRecording || state.isFinishing || steps.length + state.actions.length === 0;
  ui.open.disabled = state.isRecording;
  ui.saved.textContent = state.saved.text;
  ui.saved.className = state.saved.isError ? 'error' : '';
  // Its stand-ins must not become the default values of a script.
  ui.redact.disabled = state.isCleaned;
  ui.redact.checked ||= state.isCleaned;
  ui.redactNote.textContent = state.isCleaned ? 'The opened file has no secrets to show.' : '';

  ui.hidden.replaceChildren(...hidden.map(({ origin, count }) =>
    el('li', {}, `${requestCount(count, 'hidden ')} to `, el('code', {}, origin), ' ',
      el('button', { type: 'button', className: 'keep', title: 'Add this address to "Origins to keep"', ariaLabel: `Keep ${origin}`, onclick: () => keepOrigin(origin) }, 'Keep'))));

  const actions = withVariables(state.actions, steps, activeLinks);
  const { before, byAction } = callsByAction(actions, kept);
  const stepItems = (indexes: number[]): HTMLLIElement[] => indexes.map((index) => stepItem(itemAt(steps, index), index, itemAt(kept, index), isOneAddress));
  ui.steps.replaceChildren(...stepItems(before), ...byAction.map((calls, index) => actionItem(actions, index, calls[0], stepItems(calls))));

  ui.links.replaceChildren(...(links.length === 0 ? [el('li', { className: 'muted' }, 'No links detected yet.')] : links.map((link) =>
    el('li', {}, el('label', { className: 'inline' },
      el('input', { type: 'checkbox', checked: !state.disabledLinks.has(link.key), onchange: (event) => toggleLink(link.key, isChecked(event.target)) }),
      el('span', {}, `${describeTarget(link, steps)} ← step ${link.fromStep + 1} response `, el('code', {}, jsonPath(link.fromPath)), ` (recorded value ${shorten(link.value)})`))))));

  const language = chosenLanguage();
  const options = { redact: ui.redact.checked, skipFields: recording.skipFields };
  const isBrowser = language === 'browser';

  // A step that is sent needs a value only a left-out step returned: the script stops before its first request.
  // In the browser test the page sends its calls itself, so neither list is about it.
  const blocking = isBrowser ? [] : blockers(steps, activeLinks);
  ui.unlinked.replaceChildren(
    ...blocking.map((target) =>
      el('li', { className: 'error' }, `Cannot be replayed: ${describeTarget(target, steps)} = ${shorten(target.value)}. ${target.message} The script stops before it sends anything. ${blockerAdvice([target])}`)),
    ...(isBrowser ? [] : hardCoded(unlinked, steps, activeLinks)).map((target) =>
      el('li', { className: 'error' }, `Stays hard-coded: ${describeTarget(target, steps)} = ${shorten(target.value)}. No earlier recorded response returned it, so a replay reuses the old record.`)));

  const refusals = language === 'refusals' ? refusalTest(recording, options) : null;
  const script = isBrowser ? browserTest(recording, options) : refusals !== null ? { ...refusals, note: cookieNote(steps) }
    : generated(language, steps, activeLinks, options);
  const { run } = script;
  renderRefusals(refusals);
  ui.note.textContent = script.note;
  ui.browserNote.textContent = isBrowser && run !== null ? REPEATED_ROWS : '';
  ui.skipFieldsRow.hidden = !['playwright', 'browser'].includes(language); // the outputs that check fields
  ui.output.value = script.text;
  ui.run.replaceChildren(...(run === null ? [] : [`${run.intro} `, el('code', {}, run.command)]));
}

// Whether the box of a link is ticked: the target of its change event.
const isChecked = (target: EventTarget | null): boolean => target instanceof HTMLInputElement && target.checked;

function copyOutput(): void {
  // execCommand works in DevTools panels, where navigator.clipboard is often blocked.
  ui.output.select();
  ui.copied.textContent = document.execCommand('copy') ? 'Copied.' : 'Copy failed: select the text and press Ctrl/Cmd+C.';
}

ui.toggle.addEventListener('click', () => (state.isRecording ? stopRecording() : startRecording()));
ui.clear.addEventListener('click', clearRecording);
ui.save.addEventListener('click', saveRecording);
ui.open.addEventListener('click', () => ui.file.click());
ui.file.addEventListener('change', openRecording);
ui.copy.addEventListener('click', copyOutput);
ui.origins.addEventListener('input', render);
ui.redact.addEventListener('change', render);
for (const box of [ui.skipFields, ui.openCalls, ...Object.values(ui.statuses)]) box.addEventListener('input', render);
for (const { id } of KINDS) ui.statuses[id].placeholder = DEFAULT_STATUSES[id].join(', ');
for (const radio of document.querySelectorAll('input[name="language"]')) radio.addEventListener('change', render);

// Prefill the origin filter with the inspected page's origin.
chrome.devtools.inspectedWindow.eval<unknown>('location.origin', (...[origin]) => {
  if (typeof origin === 'string' && origin.startsWith('http') && ui.origins.value === '') ui.origins.value = origin;
  render();
});
render();

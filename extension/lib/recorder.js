// The recorder of clicks. `recorder` is sent to the page as text, so it uses nothing from outside itself.
// It writes down events: { at, page, kind, element: { tag, name }, ref, ... }. actions.js makes the actions of them.
// What is typed into a password field is never read: the event says `isPassword` and has no value.
import { PASSWORD_FIELD } from './codegen.js';

/**
 * Puts the recorder into the page when it is not there, and returns the events since the last call.
 * `startedAt` (ms) names the recording. With `isLast` the recorder takes itself away and leaves nothing behind.
 */
function recorder({ startedAt, isLast = false, passwordNames }) {
  const SLOT = Symbol.for('QADaddy recorder');
  const STORED = 'qadaddy-recorder'; // the place in sessionStorage for events the page before could not hand over
  const LEASE_MS = 90_000; // not read for this long: DevTools was closed. Chrome slows the timer of a hidden panel to one a minute
  const MAX_NAME = 80;
  const USED = ['button', 'a[href]', 'area[href]', 'input', 'select', 'textarea', 'label', 'summary',
    ...['button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'option', 'treeitem'].map((role) => `[role="${role}"]`)].join(', ');
  const BY_CHANGE = 'select, option, input[type="checkbox"], input[type="radio"]'; // `change` says what was chosen
  const CONTROLS = 'input, select, textarea, button';
  const BUTTON_INPUT = 'input[type="submit"], input[type="button"], input[type="reset"], input[type="image"]';
  const PASSWORD_NAME = new RegExp(passwordNames, 'i');

  /** Takes the stored events out of the storage. Those of another recording are dropped. */
  const takeStored = () => {
    try {
      const text = sessionStorage.getItem(STORED);
      if (text === null) return [];
      sessionStorage.removeItem(STORED);
      const stored = JSON.parse(text);
      return stored.startedAt === startedAt ? stored.events : [];
    } catch {
      return []; // a page without storage, such as a sandboxed one
    }
  };

  const running = window[SLOT];
  if (running?.startedAt === startedAt) return running.take(isLast);
  if (isLast) return takeStored();
  running?.stop();

  const listening = new AbortController();
  const pageId = Math.random();
  const refs = new WeakMap();
  const typingSince = new WeakMap();
  const passwords = new WeakSet(); // fields that were of the type password: a "show" button changes that
  const watchedRoots = new WeakSet();
  let events = takeStored();
  let readAt = Date.now();
  let frame = null;

  const stop = () => {
    listening.abort();
    delete window[SLOT];
  };
  const on = (target, type, handle) => target.addEventListener(type, (event) => {
    if (Date.now() - readAt > LEASE_MS) stop();
    else handle(event);
  }, { capture: true, signal: listening.signal });

  // ---------- what an element is called ----------

  const textOf = (node) => [...node.childNodes].map((child) =>
    (child.nodeType === Node.TEXT_NODE ? child.data : child.nodeType === Node.ELEMENT_NODE && !child.matches(CONTROLS) ? textOf(child) : '')).join('');
  const textOfIds = (el, ids) => (ids ?? '').split(/\s+/).filter(Boolean).map((id) => el.getRootNode().getElementById?.(id)?.textContent ?? '').join(' ');
  // A button says its own text. What is in a field was typed, so it is no name.
  const ownText = (el) => {
    if (el.matches(BUTTON_INPUT)) return el.value || el.alt;
    return el.matches('input, select, textarea, iframe') || el.isContentEditable ? '' : el.innerText ?? el.textContent;
  };
  const nameOf = (el) => [
    () => el.getAttribute('aria-label'),
    () => textOfIds(el, el.getAttribute('aria-labelledby')),
    () => [...(el.labels ?? [])].map(textOf).join(' '),
    () => ownText(el),
    () => el.querySelector('img[alt]')?.alt,
    ...['placeholder', 'title', 'name'].map((name) => () => el.getAttribute(name)),
  ].reduce((found, read) => found || (read() ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME), '');

  // ---------- noting ----------

  const refOf = (el) => {
    if (!refs.has(el)) refs.set(el, `${pageId}:${Math.random()}`);
    return refs.get(el);
  };
  const note = (kind, more, at = Date.now()) => events.push({ at: new Date(at).toISOString(), page: location.href, kind, ...more });
  const noteElement = (kind, el, more, at) => note(kind, { element: { tag: el.localName, name: nameOf(el) }, ref: refOf(el), ...more }, at);

  // Also those inside open shadow roots, which a search of the document does not enter.
  const notePasswords = (root = document) => root.querySelectorAll('*').forEach((el) => {
    if (el.type === 'password') passwords.add(el);
    if (el.shadowRoot) notePasswords(el.shadowRoot);
  });
  const isPassword = (el) => el.type === 'password' || passwords.has(el) || /password/i.test(el.autocomplete ?? '') || PASSWORD_NAME.test(el.name) || PASSWORD_NAME.test(el.id);

  // A click in an embedded frame is not seen here. The page only notices that the frame now has the focus.
  const noteFrame = () => {
    const focused = document.activeElement?.localName === 'iframe' ? document.activeElement : null;
    if (focused !== null && focused !== frame) noteElement('frame', focused);
    frame = focused;
  };

  const onClick = (event) => {
    if (!event.isTrusted) return;
    notePasswords();
    const path = event.composedPath().filter((node) => node instanceof Element);
    const el = path.find((node) => node.matches(USED)) ?? path.find((node) => node instanceof HTMLElement);
    // After a click on a label the browser clicks its field too.
    if (!el || el.matches('html, body') || el.matches(BY_CHANGE) || (el.matches('label') && el.control)) return;
    // ponytail: a closed shadow root cannot be seen from outside. An element of the page's own making that was hit
    // itself and shows no root has one, most likely. A closed root on a plain <div> goes unnoticed.
    const isHost = el === path[0] && el.localName.includes('-') && el.shadowRoot === null;
    noteElement('click', el, isHost ? { isHost } : {});
  };

  const onChange = (event) => {
    const [el] = event.composedPath();
    if (!event.isTrusted || !(el instanceof Element) || !el.matches('input, select, textarea') || el.type === 'file') return;
    const field = el.name || el.id;
    const since = typingSince.get(el);
    typingSince.delete(el);
    if (el.matches('select')) noteElement('select', el, { field, value: [...el.selectedOptions].map(({ label }) => label.trim()).join(', ') });
    else if (el.type === 'checkbox' || el.type === 'radio') noteElement(el.checked ? 'check' : 'uncheck', el);
    else noteElement('fill', el, { field, ...(isPassword(el) ? { isPassword: true } : { value: el.value }) }, since);
  };

  // `change` comes when the field is left. The time of the first key is kept, for the calls a page makes while you type.
  // `change` also stays inside a shadow root, where the window does not get it. `input` comes out, so it shows the root.
  const onInput = (event) => {
    const [el] = event.composedPath();
    if (!event.isTrusted || !(el instanceof Element)) return;
    if (el.type === 'password') passwords.add(el);
    if (!typingSince.has(el)) typingSince.set(el, Date.now());
    const root = el.getRootNode();
    if (root === document || watchedRoots.has(root)) return;
    watchedRoots.add(root);
    on(root, 'change', onChange);
  };

  const onPageHide = () => {
    noteFrame();
    const unread = [...takeStored(), ...events];
    events = []; // a page that comes back with the Back button still has this recorder
    if (unread.length === 0) return;
    try {
      sessionStorage.setItem(STORED, JSON.stringify({ startedAt, events: unread }));
    } catch {
      // a page without storage: these events are lost
    }
  };

  on(window, 'click', onClick);
  on(window, 'input', onInput);
  on(window, 'change', onChange);
  on(window, 'focusout', (event) => typingSince.delete(event.composedPath()[0]));
  on(window, 'blur', (event) => { if (event.target === window) setTimeout(noteFrame); });
  on(window, 'pagehide', onPageHide);
  on(window, 'pageshow', (event) => { if (event.persisted) note('open', { isBack: true }); });

  const take = (isLastTime) => {
    readAt = Date.now();
    noteFrame();
    const unread = [...takeStored(), ...events];
    events = [];
    if (isLastTime) stop();
    return unread;
  };

  notePasswords();
  frame = document.activeElement?.localName === 'iframe' ? document.activeElement : null;
  // The time this page began to load, so that its first calls come after it. Rounded up, so that it is always after the
  // click that loaded the page. Not performance.timeOrigin: that clock drifts from Date.now() when the computer sleeps.
  const isBack = performance.getEntriesByType('navigation')[0]?.type === 'back_forward';
  note('open', isBack ? { isBack } : {}, Math.max(startedAt, Date.now() + 1 - Math.floor(performance.now())));
  Object.defineProperty(window, SLOT, { value: { startedAt, take, stop }, configurable: true });
  return take(false);
}

/** The expression that the panel evaluates in the page. See `recorder` for the options. */
export const recorderCall = (options) => `(${recorder})(${JSON.stringify({ ...options, passwordNames: PASSWORD_FIELD.source })})`;

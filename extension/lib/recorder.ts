// The recorder of clicks. `recorder` is sent to the page as text, so it uses nothing from outside itself.
// It writes down events: { at, page, kind, element: { tag, name }, locator, ref, ... }. actions.ts makes the actions of them.
// What is typed into a password field is never read: the event says `isPassword` and has no value.
import { PASSWORD_FIELD } from './codegen.ts';

import type { Dialog, Locator, Row, RowPart } from './types.ts';

// What only some kinds of element have is `unknown` here, and checked where it is used: an element of the page's own making can
// have a `value` or a `name` of any kind. Kinds are told apart by localName, a selector or nodeType. Never by `instanceof`,
// which says no for an element of another frame.
type AnyElement = Element & {
  readonly [name in 'alt' | 'autocomplete' | 'checked' | 'control' | 'disabled' | 'innerText' | 'isContentEditable' | 'labels' | 'multiple' | 'name' | 'ownerSVGElement' | 'selectedOptions' | 'title' | 'type' | 'value']?: unknown;
};
/** The element a tag name gives in HTML, or an element of that name for a tag that HTML does not have. */
type ElementOf<Tag extends string> = Tag extends keyof HTMLElementTagNameMap ? HTMLElementTagNameMap[Tag] : Element & { readonly localName: Tag };

/** `hasTestIds` false answers as if the page had no test ids. `hasWays` asks lookUp() for the ways too. */
interface LookUpOptions { hasTestIds?: boolean; hasWays?: boolean }
/** A locator with what tells whether another element is found by it too. */
type Candidate = Locator & { isFound: (other: Element, name: string) => boolean };
interface Shown { isShown?: true }
interface LocatorRules {
  locatorOf: (used: Element, options?: LookUpOptions) => Locator;
  describe: (used: Element) => { locator: Locator; ways: Row[] };
}

/**
 * An event as the recorder notes it. `ref` (which element), `field`, `isPassword` and `ways` matter only while recording.
 * It is no action: addEvents() checks each event, as the page can change anything in it, and a `value` or a `field` read
 * from an element of the page's own making can be of any kind.
 */
interface PageEvent {
  at: string;
  page: string;
  kind: 'open' | 'click' | 'fill' | 'select' | 'check' | 'uncheck' | 'frame' | 'dialog';
  element?: { tag: string; name: string }; ref?: string; locator?: Locator; ways?: Row[];
  field?: unknown; value?: unknown; values?: string[]; leftAt?: string;
  isPassword?: true; isHost?: true; isBack?: true;
  type?: Dialog['type']; isAccepted?: boolean;
}
type Noted = Omit<PageEvent, 'at' | 'page' | 'kind'>;
/** How an element is found again. Without `locator` the rules failed on this page. */
interface FoundAgain { locator: Locator | undefined; ways?: Row[] }
type Described = Pick<PageEvent, 'element' | 'ref' | 'locator' | 'ways'>;
/** The last press of the mouse button. */
interface Press { el: Element; at: number; x: number; y: number; isMouse: boolean; isHost: boolean; seen: Described; hasMoved: boolean; labelClick?: Event; isDone: boolean }
/** What is typed into a field: the time and the locator at the first key, and the value at the last one. */
interface Typing { at: number; found: FoundAgain; value?: unknown; isKept?: true }
/** What the recorder keeps in the window. Events stored in the page come back from it, and can be anything there. */
interface Running {
  startedAt: number;
  take: (isLastTime: boolean) => unknown[];
  stop: () => void;
  lookUp: (el: Element, options?: LookUpOptions) => { element: Element; locator: Locator | undefined; ways?: Row[] };
}
/** What a question of the browser is asked with, as the DOM says. */
type Texts = [message?: string, defaultValue?: string];
/** `startedAt` (ms) names the recording. With `isLast` the recorder takes itself away. */
export interface RecorderOptions { startedAt: number; isLast?: boolean }

/**
 * Makes `{ locatorOf, describe }`. `locatorOf(element)` says how Playwright finds the element again: { by, name, role, nth, of }. `by` is the first
 * of testid, role, label, placeholder, text and css that finds this one element and no other. `nth` (from 0) is there only
 * when none does, and `of` is how many there were. `isShown` says that a hidden copy looks like it too, which does not count. `describe(element)` adds its `ways`, see waysOf(). Sent to the page as text too. With `hasTestIds` false it answers as if the page had no test ids.
 * Roles, names and texts are read the way Playwright 1.66 reads them, since a name that differs finds nothing. Left out:
 * names inside a table, figure or fieldset, and `aria-owns`. What is in a field was typed, so no name that holds it is used.
 */
function locatorRules(): LocatorRules {
  const TYPED = '\0'; // stands for what is in a field. No name on a page has it
  const MAX_NAME = 100;
  const RECORD_ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/i; // another run has another one
  const PLAIN_ID = /^[a-z]+([_-][a-z]+)*$/i; // not "radix-12" or "a8f3": those change with each build or load
  const words = (text: string): string[] => text.split(' ');

  const VALID_ROLES = words('alert alertdialog application article banner blockquote button caption cell checkbox code columnheader combobox complementary contentinfo definition deletion dialog directory document emphasis feed figure form generic grid gridcell group heading img insertion link list listbox listitem log main mark marquee math meter menu menubar menuitem menuitemcheckbox menuitemradio navigation none note option paragraph presentation progressbar radio radiogroup region row rowgroup rowheader scrollbar search searchbox separator slider spinbutton status strong subscript superscript switch tab table tablist tabpanel term textbox time timer toolbar tooltip tree treegrid treeitem');
  const TAG_ROLES: Record<string, string> = {
    article: 'article', aside: 'complementary', blockquote: 'blockquote', button: 'button', datalist: 'listbox', details: 'group', dialog: 'dialog', fieldset: 'group', figure: 'figure', h1: 'heading', h2: 'heading',
    h3: 'heading', h4: 'heading', h5: 'heading', h6: 'heading', hr: 'separator', main: 'main', math: 'math', meter: 'meter', nav: 'navigation', optgroup: 'group', option: 'option', output: 'status', progress: 'progressbar', search: 'search', svg: 'img', textarea: 'textbox',
  };
  const INPUT_ROLES: Record<string, string> = { button: 'button', submit: 'button', reset: 'button', image: 'button', file: 'button', checkbox: 'checkbox', radio: 'radio', number: 'spinbutton', range: 'slider', search: 'searchbox' };
  const BUTTON_NAMES: Record<string, string> = { submit: 'Submit', reset: 'Reset' };
  // Roles named by what is in the element, and those whose content is no part of the name of an element around them.
  const NAMED_BY_CONTENT = words('button cell checkbox columnheader gridcell heading link menuitem menuitemcheckbox menuitemradio option radio row rowheader switch tab tooltip treeitem');
  const NOT_IN_A_NAME = words('alert alertdialog application article banner blockquote complementary dialog directory document feed figure form generic grid group img log main marquee math menubar navigation note radiogroup search separator status tablist tabpanel timer toolbar tree treegrid');
  const FIELD_ROLES = words('textbox searchbox combobox listbox progressbar scrollbar slider spinbutton meter');
  const FOUND_BY_ROLE = [...NAMED_BY_CONTENT.filter((role) => !['row', 'columnheader', 'rowheader', 'tooltip'].includes(role)), 'textbox', 'searchbox', 'combobox', 'listbox', 'slider', 'spinbutton', 'img'];
  const FOCUSABLE = 'a[href], area[href], button, details, input, select, textarea, [tabindex]';

  // ---------- what the page gives, for the compiler ----------

  // A value as a regular expression or a key reads it: as text.
  const toText = (value: unknown): string => `${value}`;
  // A value that a method of text is called on. Anything else fails as that call did, with a TypeError.
  const asText = (value: unknown): string => {
    if (typeof value === 'string') return value;
    throw new TypeError(`Expected text, not ${typeof value}.`);
  };
  // A value that is there by construction. Should it not be, reading it failed before with a TypeError, and so does this.
  const there = <T>(value: T | null | undefined, what: string): T => {
    if (value === null || value === undefined) throw new TypeError(`Expected ${what}.`);
    return value;
  };
  const isText = (node: Node): node is Text => node.nodeType === Node.TEXT_NODE;
  const isElement = (node: Node): node is Element => node.nodeType === Node.ELEMENT_NODE;
  const isElementLike = (value: unknown): value is Element => typeof value === 'object' && value !== null && 'nodeType' in value && value.nodeType === Node.ELEMENT_NODE;
  const isDocument = (node: Node): node is Document => node.nodeType === Node.DOCUMENT_NODE;
  const isTree = (node: Node): node is Document | DocumentFragment => isDocument(node) || node.nodeType === Node.DOCUMENT_FRAGMENT_NODE;
  const isShadowRoot = (node: Node): node is ShadowRoot => node.nodeType === Node.DOCUMENT_FRAGMENT_NODE && 'host' in node;
  // The element whose shadow root holds `node`. What another root calls its host fails as before, with a TypeError.
  const hostOf = (node: Node): Element | undefined => {
    const root = node.getRootNode();
    const host = 'host' in root ? root.host : undefined;
    if (host === undefined || isElementLike(host)) return host;
    throw new TypeError(`Expected an element, not ${typeof host}.`);
  };
  // A document and a shadow root find an element by its id. An element that is in neither has no such root.
  const byId = (root: Node, id: string): Element | null | undefined => (isTree(root) ? root.getElementById(id) : undefined);
  // The document or the shadow root that holds `node`. An element that is in neither fails as before, with a TypeError.
  const treeOf = (node: Node): Document | ShadowRoot => {
    const root = node.getRootNode();
    if (isDocument(root) || isShadowRoot(root)) return root;
    throw new TypeError('Expected a document or a shadow root.');
  };
  const hasLabels = (el: AnyElement): el is AnyElement & { labels: NodeListOf<HTMLLabelElement> | null } => el.labels !== undefined;

  const plain = (text: string): string => text.replace(/[\u200b\u00ad]/g, '').trim().replace(/\s+/g, ' ');
  const attribute = (el: Element, name: string): string => el.getAttribute(name) ?? '';
  const isOneOf = <Tag extends string>(el: Element, ...tags: Tag[]): el is ElementOf<Tag> => {
    const names: string[] = tags;
    return names.includes(el.localName);
  };
  const parentOf = (el: Element): Element | null => el.assignedSlot ?? el.parentElement ?? hostOf(el) ?? null;

  // A focus or an aria- attribute says that an element is more than a decoration.
  const isMeant = (el: AnyElement): boolean => (el.matches(FOCUSABLE) && !el.disabled) || el.getAttributeNames().some((name) => name.startsWith('aria-'));
  const isPlainRole = (role: string): boolean => role === 'none' || role === 'presentation';
  const tagRole = (el: Element): string => {
    if (isOneOf(el, 'a', 'area')) return el.hasAttribute('href') ? 'link' : '';
    if (isOneOf(el, 'input')) return el.type === 'hidden' ? '' : el.list && /^(text|search|email|tel|url)$/.test(el.type) ? 'combobox' : INPUT_ROLES[el.type] ?? 'textbox';
    if (isOneOf(el, 'select')) return el.multiple || el.size > 1 ? 'listbox' : 'combobox';
    if (isOneOf(el, 'img')) return el.getAttribute('alt') === '' && !el.title && !isMeant(el) ? 'presentation' : 'img';
    if (!isOneOf(el, 'td')) return TAG_ROLES[el.localName] ?? '';
    const table = el.closest('table');
    const tableRole = table === null ? '' : roleOf(table);
    return isPlainRole(tableRole) ? tableRole : /grid$/.test(tableRole) ? 'gridcell' : 'cell';
  };
  const roleOf = (el: Element): string => {
    const given = words(attribute(el, 'role').toLowerCase()).find((role) => VALID_ROLES.includes(role));
    return given === undefined || (isPlainRole(given) && isMeant(el)) ? tagRole(el) : given;
  };

  const isDrawn = (el: Element): boolean => el.checkVisibility() && getComputedStyle(el).visibility === 'visible';
  const isCode = (el: Element): boolean => el.matches('style, script, noscript, template');
  // Hidden from a screen reader.
  const isHidden = (el: Element): boolean => {
    if (isCode(el)) return true;
    if (!isOneOf(el, 'slot')) {
      if (getComputedStyle(el).display === 'contents') return ![...el.childNodes].some((child) => (isText(child) ? child.data.trim() !== '' : isElement(child) && !isHidden(child)));
      if (!isDrawn(isOneOf(el, 'option') ? el.closest('select') ?? el : el)) return true;
    }
    for (let node: Element | null = el; node !== null; node = parentOf(node)) {
      if (attribute(node, 'aria-hidden').toLowerCase() === 'true' || (node.parentElement?.shadowRoot && !node.assignedSlot)) return true;
    }
    return false;
  };

  // ---------- the accessible name ----------

  const labelledBy = (el: Element): Element[] => attribute(el, 'aria-labelledby').split(/\s+/).filter(Boolean).flatMap((id) => byId(el.getRootNode(), id) ?? []);

  // The text a style sheet puts before or after the content: an icon of a font, a star.
  const drawnText = (el: Element, pseudo: string): string => {
    const { content, display, visibility } = getComputedStyle(el, pseudo);
    if (content === 'none' || content === 'normal' || display === 'none' || visibility === 'hidden') return '';
    const TEXT = /"((?:[^"\\]|\\.)*)"|attr\(([\w-]+)\)/g;
    const spoken = content.replace(/^.*\/\s*(?=["a])/, '');
    if (spoken.replace(TEXT, '').trim() !== '') return '';
    const text = [...spoken.matchAll(TEXT)].map(([, quoted, name]) => (name === undefined ? there(quoted, 'a quoted text').replace(/\\(.)/g, '$1') : attribute(el, name))).join('');
    return display === 'inline' ? text : ` ${text} `;
  };

  interface How { part: '' | 'content' | 'label'; isReferred?: boolean; isHiddenOk?: boolean; seen: Set<Element> }
  // `how`: { part, isReferred, isHiddenOk, seen }. `part` is '' for the element that is named, 'content' inside it, and
  // 'label' in a label or in what aria-labelledby points to, where any text counts.
  const contentName = (el: AnyElement, how: How): string => {
    if (el.isContentEditable) return TYPED;
    const isShown = (text: Text): boolean => how.isHiddenOk || !((el.shadowRoot && !text.assignedSlot) || (isOneOf(el, 'details') && !el.open));
    const nameOfNode = (node: Node): string => {
      if (isText(node)) return isShown(node) ? node.data : '';
      if (!isElement(node)) return '';
      const name = nameOf(node, how);
      return getComputedStyle(node).display === 'inline' && !isOneOf(node, 'br') ? name : ` ${name} `;
    };
    const slotted = isOneOf(el, 'slot') ? el.assignedNodes() : [];
    const nodes = slotted.length > 0 ? slotted : [...el.childNodes, ...(el.shadowRoot?.childNodes ?? [])].filter((node) => !('assignedSlot' in node && node.assignedSlot));
    return [drawnText(el, '::before'), ...nodes.map(nameOfNode), drawnText(el, '::after')].join('');
  };

  const nameFromLabels = (el: HTMLInputElement | HTMLButtonElement | HTMLSelectElement | HTMLTextAreaElement, seen: Set<Element>): string | null => {
    seen.add(el); // what is in the field itself is no part of its name
    const labels = [...(el.labels ?? [])];
    return labels.length === 0 ? null : labels.map((label) => nameOf(label, { part: 'label', isHiddenOk: isHidden(label), seen })).filter(Boolean).join(' ');
  };

  // The name HTML gives an element, or null when that is its content.
  const htmlName = (el: AnyElement, seen: Set<Element>): unknown => {
    const { title } = el;
    if (isOneOf(el, 'input') && /^(button|submit|reset)$/.test(el.type)) return el.value.trim() ? el.value : BUTTON_NAMES[el.type] ?? title;
    if (isOneOf(el, 'input', 'button', 'select', 'textarea')) {
      const fromLabels = nameFromLabels(el, seen);
      if (fromLabels !== null || isOneOf(el, 'button')) return fromLabels;
      if (el.type === 'file') return 'Choose File';
      if (isOneOf(el, 'input') && el.type === 'image') return el.alt || title || 'Submit';
      return title || (/^(text|password|number|search|tel|email|url|textarea)$/.test(el.type) ? attribute(el, 'placeholder') : '');
    }
    if (isOneOf(el, 'img', 'area')) return el.alt || title;
    if (isOneOf(el, 'option', 'optgroup')) return attribute(el, 'label') || null;
    const drawing = isOneOf(el, 'svg') || el.ownerSVGElement ? [...el.children].find((child) => isOneOf(child, 'title')) : undefined;
    return drawing?.textContent ?? null;
  };

  const nameOf = (el: Element, how: How): string => {
    const { part, isReferred, isHiddenOk, seen } = how;
    if (seen.has(el) || isCode(el) || (!isHiddenOk && isHidden(el))) return '';
    const named = isReferred ? [] : labelledBy(el);
    const referred = named.map((other) => nameOf(other, { part: 'label', isReferred: true, isHiddenOk: isHidden(other), seen })).join(' ');
    if (referred !== '') return referred;
    const role = roleOf(el);
    const isPlain = isPlainRole(role);
    if (part !== '' && role === 'menu') return '';
    if (part !== '' && FIELD_ROLES.includes(role)) return TYPED;
    const label = attribute(el, 'aria-label');
    const given = label.trim() === '' && !isPlain ? htmlName(el, seen) : label;
    seen.add(el);
    if (given !== null && !(isPlain && label.trim() === '')) return asText(given);
    const isByContent = NAMED_BY_CONTENT.includes(role) || isOneOf(el, 'summary') || part === 'label' || (part === 'content' && !NOT_IN_A_NAME.includes(role));
    const content = isByContent ? contentName(el, { ...how, part: part || 'content' }) : '';
    return (part === '' ? content.trim() : content) || (isPlain ? '' : attribute(el, 'title'));
  };
  const accessibleName = (el: Element): string => plain(nameOf(el, { part: '', seen: new Set() }));

  // ---------- which element ----------

  // All elements, also those in open shadow roots.
  const everything = (root: Document | ShadowRoot = document): Element[] => {
    const found = [...root.querySelectorAll('*')];
    return [...found, ...found.flatMap((el) => (el.shadowRoot ? everything(el.shadowRoot) : []))];
  };
  // Some pages keep a copy of a list that nobody can use, from another tab or the page before. CSS takes it for visible.
  const isCopy = (el: Element): boolean => el.closest('[aria-hidden="true"], [inert]') !== null || (hostOf(el) !== undefined && isCopy(there(hostOf(el), 'the host')));

  // A checkbox that is drawn with CSS is often hidden, or lies under the drawing. Playwright clicks only what it can hit.
  const isCheckable = (el: Element): el is HTMLInputElement => el.matches('input[type="checkbox"], input[type="radio"]');
  const reachable = (el: Element): Element => {
    const [label] = isCheckable(el) ? there(el.labels, 'the labels of a field') : [];
    if (label === undefined) return el;
    const { left, top, width, height } = el.getBoundingClientRect();
    const hit = treeOf(el).elementFromPoint(left + width / 2, top + height / 2); // null outside the window
    return width > 0 && height > 0 && (hit === null || hit === el) ? el : label;
  };

  // Selectors that do not depend on the place of the element, as { name, isFound }, the ones on the element itself first.
  // An address with a query is not used: it can hold a token.
  const selectorsOf = (el: AnyElement): { name: string; isFound: (other: Element) => boolean }[] => {
    const tag = CSS.escape(el.localName);
    const having = (names: string[], start = ''): string[] => names.filter((name) => attribute(el, name) !== '').map((name) => `${start}[${name}=${JSON.stringify(attribute(el, name))}]`);
    const value = /^(radio|checkbox)$/.test(toText(el.type)) ? having(['value']).join('') : '';
    const own = [...having(['data-test', 'data-test-id', 'data-qa', 'data-cy']), ...(PLAIN_ID.test(el.id) ? [`#${el.id}`] : []), ...having(['name'], tag).map((selector) => selector + value), ...having(['href'], tag).filter((selector) => !selector.includes('?'))];
    const around = el.parentElement?.closest('[id]');
    const aroundId = around && PLAIN_ID.test(around.id) ? around.id : null;
    // For Playwright the inside of a shadow root is inside the element that has it.
    const isAround = (other: Element | null): boolean => other !== null && (other.id === aroundId || isAround(parentOf(other)));
    return [
      ...own.map((selector) => ({ name: selector, isFound: (other: Element) => other.matches(selector) })),
      ...(aroundId === null ? [] : [...own, tag]).map((selector) => ({ name: `#${aroundId} ${selector}`, isFound: (other: Element) => other.matches(selector) && isAround(parentOf(other)) })),
    ];
  };

  // The shortest way down to the element by tags and places.
  const pathTo = (el: Element, isOnlyOne: (path: string) => boolean): string => {
    let path = '';
    for (let node: Element | null = el; node !== null; node = node.parentElement) {
      const { localName } = node;
      const alike = [...(node.parentNode?.children ?? [])].filter((other) => other.localName === localName);
      const step = PLAIN_ID.test(node.id) ? `#${node.id}` : `${CSS.escape(localName)}${alike.length > 1 ? `:nth-of-type(${alike.indexOf(node) + 1})` : ''}`;
      path = path === '' ? step : `${step} > ${path}`;
      if (isOnlyOne(path)) break;
    }
    return path;
  };

  // ---------- the row of an element ----------

  const ROW = 'li, tr, article, [role="listitem"], [role="row"], [role="treeitem"]';
  const ROW_ROLE = /^(listitem|row|treeitem)$/;
  const MAX_IDS = 8; // of one row
  const MAX_ROWS = 3; // rows in rows
  const kindOf = (row: Element): string => (ROW_ROLE.test(attribute(row, 'role')) ? `[role="${attribute(row, 'role')}"]` : row.localName);
  // The words in a text that can be the id of a record, also inside "room-<id>-delete". Which of them are, the answers tell.
  const UUID = /[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi;
  const idsIn = (text: string): string[] => [
    ...text.match(UUID) ?? [],
    ...[...text.replace(UUID, ' ').split(/[^\w.~:+=-]+/), ...text.replace(UUID, ' ').split(/[^A-Za-z0-9]+/)].filter((word) => /^\d{6,}$/.test(word) || (word.length >= 12 && /\d/.test(word) && /[a-z]/i.test(word))),
  ];
  // The attributes that can hold an id. Not `value`: that can be typed.
  const idAttributes = (node: Element): [string, string][] => node.getAttributeNames().filter((name) => /^(id|href|data-[\w-]+)$/.test(name)).map((name) => [name, attribute(node, name)]);

  const search = (used: Element, { hasTestIds = true }: LookUpOptions = {}): { locatorOf: () => Locator; waysOf: () => Row[] } => {
    const elements = everything();
    const el: AnyElement = reachable(used);
    const texts = new Map<Node, string>();
    // All text in an element, hidden or not, as getByText and getByLabel read it.
    const rawText = (node: Node): string => {
      if (isText(node)) return node.data;
      const known = texts.get(node);
      if (known !== undefined) return known;
      const read = (): string => {
        const element: AnyElement | undefined = isElement(node) ? node : undefined;
        if (element?.matches('script, noscript, style, head, head *')) return '';
        // React keeps what is typed into a text area in its content too.
        if (element?.isContentEditable || (element?.matches('textarea') && element.value !== '')) return TYPED;
        if (element?.matches('input')) return /^(submit|button|reset)$/.test(toText(element.type)) ? asText(element.value) : '';
        return [...node.childNodes, ...(element?.shadowRoot ? [element.shadowRoot] : [])].filter(({ nodeType }) => nodeType !== Node.COMMENT_NODE).map(rawText).join('');
      };
      const text = read();
      texts.set(node, text);
      return text;
    };
    const textOf = (node: Node): string => plain(rawText(node));
    const isInnermost = (node: Element, text: string): boolean => ![...node.children, ...(node.shadowRoot ? [node.shadowRoot] : [])].some((child) => textOf(child) === text);
    const labelsOf = (node: AnyElement): string[] => {
      const named = labelledBy(node);
      if (named.length > 0) return named.map(textOf);
      return attribute(node, 'aria-label').trim() ? [plain(attribute(node, 'aria-label'))] : (hasLabels(node) ? [...(node.labels ?? [])] : []).map(textOf);
    };

    /**
     * The elements that look alike, as { found, shown }. Hidden copies do not count, and `shown` is then { isShown: true }. When
     * the one that is looked for stands in a hidden part itself, all of them count: some pages mark a part wrongly.
     */
    const lookAlikes = (isAlike: (other: Element) => boolean, isWanted: (other: Element) => boolean): { found: Element[]; shown: Shown } => {
      const all = elements.filter(isAlike);
      const usable = all.filter((other) => !isCopy(other));
      return usable.length < all.length && usable.some(isWanted) ? { found: usable, shown: { isShown: true } } : { found: all, shown: {} };
    };

    const role = el.type === 'password' ? '' : roleOf(el); // HTML gives a password field no role
    const all: Candidate[] = [
      { by: 'testid', name: attribute(el, 'data-testid'), isFound: (other, name) => attribute(other, 'data-testid') === name },
      { by: 'role', role, name: FOUND_BY_ROLE.includes(role) ? accessibleName(el) : '', isFound: (other, name) => roleOf(other) === role && accessibleName(other) === name },
      { by: 'label', name: labelsOf(el)[0] ?? '', isFound: (other, name) => labelsOf(other).includes(name) },
      { by: 'placeholder', name: attribute(el, 'placeholder'), isFound: (other, name) => attribute(other, 'placeholder') === name },
      { by: 'text', name: textOf(el), isFound: (other, name) => textOf(other) === name && isInnermost(other, name) },
      ...selectorsOf(el).map((selector) => ({ by: 'css' as const, ...selector })),
    ];
    const candidates = all.filter(({ by, name }) => hasTestIds || (by !== 'testid' && !/\[data-/.test(name)))
      .filter(({ name }) => name !== '' && name.length <= MAX_NAME && !name.includes(TYPED) && !RECORD_ID.test(name));

    const locatorOf = (): Locator => {
      let numbered: Locator | null = null;
      for (const { isFound, ...locator } of candidates) {
        // getByText finds the innermost element with the words. A click on that is a click on the one around it.
        const isWanted = (other: Element): boolean => other === el || (locator.by === 'text' && el.contains(other));
        const { found, shown } = lookAlikes((other) => isFound(other, locator.name), isWanted);
        const at = found.findIndex(isWanted);
        if (at !== -1 && found.length === 1) return { ...locator, ...shown };
        if (at !== -1) numbered ??= { ...locator, nth: at, of: found.length, ...shown };
      }
      if (numbered !== null) return numbered;
      const matching = (selector: string): { found: Element[]; shown: Shown } => lookAlikes((other) => other.matches(selector), (other) => other === el);
      const name = pathTo(el, (selector) => matching(selector).found.length === 1);
      const { found, shown } = matching(name);
      return { by: 'css', name, ...(found.length === 1 ? {} : { nth: found.indexOf(el), of: found.length }), ...shown };
    };

    const holds = (node: Element, { kind, in: place, isOwn, id }: RowPart): boolean => node.matches(kind) && (place === 'text' ? rawText(node).includes(id)
      : (isOwn ? [node] : [...node.querySelectorAll(`[${place}]`)]).some((one) => attribute(one, place).includes(id)));
    const idsOf = (row: Element): RowPart[] => {
      const kind = kindOf(row);
      const isRow = row.matches(ROW);
      const own = isRow ? [...row.querySelectorAll('*')].filter((node) => node.parentElement?.closest(ROW) === row) : []; // not in a row in this row
      const texts = (isRow ? [row, ...own] : []).filter((node: AnyElement) => !node.isContentEditable).flatMap((node) => [...node.childNodes]).filter(isText);
      const found: RowPart[] = [
        ...idAttributes(row).flatMap(([name, value]) => idsIn(value).map((id) => ({ kind, in: name, isOwn: true as const, id }))),
        ...texts.flatMap((node) => idsIn(node.data).map((id) => ({ kind, in: 'text', id }))),
        ...own.flatMap((node) => idAttributes(node).flatMap(([name, value]) => idsIn(value).map((id) => ({ kind, in: name, id })))),
      ];
      return found.filter((one, at) => found.findIndex(({ id }) => id === one.id) === at).slice(0, MAX_IDS);
    };

    /**
     * The ways to find the element by the id of its record: [{ rows: [{ kind, in, isOwn, id, isShown }], locator }], the best first.
     * `kind` is the tag or the role of the row, `in` is 'text' or the attribute that holds the id, and `isOwn` says that it is
     * the row's own one. Each way finds this one element. Without `locator` the row itself is the element.
     */
    const waysOf = (): Row[] => {
      const isUsed = el.matches(FOCUSABLE) || FOUND_BY_ROLE.includes(role) || isOneOf(el, 'summary', 'label');
      const target = isUsed && role !== 'cell' && role !== 'gridcell' ? el : el.closest('td, [role="cell"], [role="gridcell"]') ?? el; // the words in a cell are the record's
      const isNamed = isUsed && target === el && role !== 'cell' && role !== 'gridcell';
      const levels: { node: Element; ids: RowPart[] }[] = [];
      for (let node: Element | null = target; node !== null && levels.length < MAX_ROWS; node = node.parentElement) {
        const ids = node.matches(ROW) || idAttributes(node).some(([, value]) => idsIn(value).length > 0) ? idsOf(node) : [];
        if (ids.length > 0) levels.push({ node, ids });
      }
      const wayOf = (row: Element, rows: [RowPart] | [RowPart, RowPart]): Row[] => {
        const outer = rows.length === 1 ? null : elements.filter((node) => holds(node, rows[0]));
        const inner = there(rows.at(-1), 'a row');
        const { found: last, shown } = lookAlikes((node) => holds(node, inner) && (outer === null || outer.some((other) => other !== node && other.contains(node))), (node) => node === row);
        if (!last.includes(row)) return [];
        const marked = [...rows.slice(0, -1), { ...inner, ...shown }]; // what is in a hidden row is hidden too
        if (row === target) return last.length === 1 ? [{ rows: marked }] : [];
        const steps: string[] = [];
        for (let node: Element = target; node !== row; node = there(node.parentElement, 'the row around the element')) {
          const { localName } = node;
          steps.unshift(`${CSS.escape(localName)}:nth-of-type(${[...there(node.parentNode, 'the parent of the element').children].filter((other) => other.localName === localName).indexOf(node) + 1})`);
        }
        const path = steps.join(' > ');
        const byPath: Candidate = { by: 'css', name: path, isFound: (other) => other.matches(path) };
        for (const { isFound, ...locator } of [...(isNamed ? candidates : []), byPath]) {
          const isWanted = (other: Element): boolean => other === target || (locator.by === 'text' && target.contains(other));
          const { found, shown: own } = lookAlikes((other) => isFound(other, locator.name) && last.some((one) => one !== other && one.contains(other)), isWanted);
          if (found.length === 1 && isWanted(there(found[0], 'the element'))) return [{ rows: marked, locator: { ...locator, ...own } }];
        }
        return [];
      };
      const single = levels.flatMap(({ node, ids }) => ids.flatMap((id) => wayOf(node, [id]).map((way) => ({ id, way }))));
      const isAlone = (id: RowPart): boolean => single.some((one) => one.id === id);
      const pairs = levels.flatMap(({ node, ids }, at) => levels.slice(at + 1).flatMap((outer) => ids.filter((id) => !isAlone(id)).flatMap((id) => outer.ids.flatMap((other) => wayOf(node, [other, id])))));
      return [...single.map(({ way }) => way), ...pairs];
    };

    return { locatorOf, waysOf };
  };
  return {
    locatorOf: (used, options) => search(used, options).locatorOf(),
    describe: (used) => {
      const { locatorOf, waysOf } = search(used);
      return { locator: locatorOf(), ways: waysOf() };
    },
  };
}

/**
 * Puts the recorder into the page when it is not there, and returns the events since the last call.
 * `startedAt` (ms) names the recording. With `isLast` the recorder takes itself away and leaves nothing behind.
 * `makeLocatorOf` is `locatorRules`.
 */
function recorder({ startedAt, isLast = false, passwordNames }: RecorderOptions & { passwordNames: string }, makeLocatorOf: () => LocatorRules): unknown[] {
  const SLOT: unique symbol = Symbol.for('QADaddy recorder');
  const STORED = 'qadaddy-recorder'; // the place in sessionStorage for events the page before could not hand over
  const LEASE_MS = 90_000; // not read for this long: DevTools was closed. Chrome slows the timer of a hidden panel to one a minute
  const MAX_NAME = 80;
  const USED = ['button', 'a[href]', 'area[href]', 'input', 'select', 'textarea', 'label', 'summary',
    ...['button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'treeitem', 'combobox'].map((role) => `[role="${role}"]`)].join(', ');
  const BY_CHANGE = 'select, option, input[type="checkbox"], input[type="radio"]'; // `change` says what was chosen
  const CONTROLS = 'input, select, textarea, button';
  const BUTTON_INPUT = 'input[type="submit"], input[type="button"], input[type="reset"], input[type="image"]';
  const PASSWORD_NAME = new RegExp(passwordNames, 'i');
  const SLOP_PX = 10; // a hand that moves less than this while it presses did not mean to move
  const TAP_MS = 1_000; // a tap gives its click within this time

  // ---------- what the page gives, for the compiler ----------

  // The window, with the recorder under its symbol and the questions of the browser as the page may have changed them.
  const page: Window & { [SLOT]?: Running } = window;
  const dialogs: Record<Dialog['type'], (...texts: Texts) => unknown> = window;
  // A value as a regular expression reads it: as text.
  const toText = (value: unknown): string => `${value}`;
  // A value that a method of text is called on. Anything else fails as that call did, with a TypeError.
  const asText = (value: unknown): string => {
    if (typeof value === 'string') return value;
    throw new TypeError(`Expected text, not ${typeof value}.`);
  };
  // A value that is there by construction. Should it not be, reading it failed before with a TypeError, and so does this.
  const there = <T>(value: T | null | undefined, what: string): T => {
    if (value === null || value === undefined) throw new TypeError(`Expected ${what}.`);
    return value;
  };
  const isText = (node: Node): node is Text => node.nodeType === Node.TEXT_NODE;
  const isElement = (node: Node): node is Element => node.nodeType === Node.ELEMENT_NODE;
  const isElementLike = (value: unknown): value is Element => typeof value === 'object' && value !== null && 'nodeType' in value && value.nodeType === Node.ELEMENT_NODE;
  const isTree = (node: Node): node is Document | DocumentFragment => node.nodeType === Node.DOCUMENT_NODE || node.nodeType === Node.DOCUMENT_FRAGMENT_NODE;
  const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
  const isPointer = (event: Event): event is PointerEvent => 'pointerType' in event;
  // The element whose shadow root holds `node`. What another root calls its host fails as before, with a TypeError.
  const hostOf = (node: Node): Element | undefined => {
    const root = node.getRootNode();
    const host = 'host' in root ? root.host : undefined;
    if (host === undefined || isElementLike(host)) return host;
    throw new TypeError(`Expected an element, not ${typeof host}.`);
  };
  const hasLabels = (el: AnyElement): el is AnyElement & { labels: NodeListOf<HTMLLabelElement> | null } => el.labels !== undefined;
  const hasOptions = (el: AnyElement): el is AnyElement & { selectedOptions: HTMLCollectionOf<HTMLOptionElement> | null } => el.selectedOptions !== undefined;

  /** Takes the stored events out of the storage. Those of another recording are dropped. */
  const takeStored = (): unknown[] => {
    try {
      const text = sessionStorage.getItem(STORED);
      if (text === null) return [];
      sessionStorage.removeItem(STORED);
      const stored: unknown = JSON.parse(text);
      return isObject(stored) && stored.startedAt === startedAt && Array.isArray(stored.events) ? stored.events : [];
    } catch {
      return []; // a page without storage, such as a sandboxed one
    }
  };

  const running = page[SLOT];
  if (running?.startedAt === startedAt) return running.take(isLast);
  if (isLast) return takeStored();
  running?.stop();

  const listening = new AbortController();
  const pageId = Math.random();
  const refs = new WeakMap<Element, string>();
  const typing = new WeakMap<EventTarget, Typing>(); // field -> { at, found } at the first key, and { value } at the last one
  let typingIn: AnyElement | null = null;
  const passwords = new WeakSet<Element>(); // fields that were of the type password: a "show" button changes that
  const watchedRoots = new WeakSet<Node>();
  let press: Press | null = null; // the last press of the mouse button: { el, at, x, y, isMouse, isHost, seen, hasMoved, labelClick, isDone }
  let events = takeStored();
  let readAt = Date.now();
  let frame: Element | null = null;

  // A question of the browser holds the page until it is answered. Only which button was pressed is noted, no text.
  const asking = (['alert', 'confirm', 'prompt'] as const).map((type) => {
    const ask = dialogs[type];
    const asked = (...texts: Texts): unknown => {
      const answer = ask.apply(window, texts);
      note('dialog', { type, isAccepted: answer !== false && answer !== null });
      return answer;
    };
    dialogs[type] = asked;
    return () => { if (dialogs[type] === asked) dialogs[type] = ask; };
  });

  const stop = (): void => {
    asking.forEach((putBack) => putBack());
    listening.abort();
    delete page[SLOT];
  };
  const on = (target: EventTarget, type: string, handle: (event: Event) => void): void => target.addEventListener(type, (event) => {
    if (Date.now() - readAt > LEASE_MS) stop();
    else handle(event);
  }, { capture: true, signal: listening.signal });

  // ---------- what an element is called ----------

  const textOf = (node: Node): string => [...node.childNodes].map((child) =>
    (isText(child) ? child.data : isElement(child) && !child.matches(CONTROLS) ? textOf(child) : '')).join('');
  const textOfIds = (el: Element, ids: string | null): string => (ids ?? '').split(/\s+/).filter(Boolean).map((id) => {
    const root = el.getRootNode();
    return (isTree(root) ? root.getElementById(id) : undefined)?.textContent ?? '';
  }).join(' ');
  // A button says its own text. What is in a field was typed, so it is no name.
  const ownText = (el: AnyElement): unknown => {
    if (el.matches(BUTTON_INPUT)) return el.value || el.alt;
    return el.matches('input, select, textarea, iframe') || el.isContentEditable ? '' : el.innerText ?? el.textContent;
  };
  const altOf = (image: AnyElement | null): unknown => image?.alt;
  const nameOf = (el: AnyElement): string => [
    (): unknown => el.getAttribute('aria-label'),
    () => textOfIds(el, el.getAttribute('aria-labelledby')),
    () => (hasLabels(el) ? [...(el.labels ?? [])] : []).map(textOf).join(' '),
    () => ownText(el),
    () => altOf(el.querySelector('img[alt]')),
    ...['placeholder', 'title', 'name'].map((name) => () => el.getAttribute(name)),
  ].reduce<string>((found, read) => found || asText(read() ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME), '');

  // ---------- noting ----------

  const refOf = (el: Element): string => {
    const known = refs.get(el);
    if (known !== undefined) return known;
    const ref = `${pageId}:${Math.random()}`;
    refs.set(el, ref);
    return ref;
  };
  const rules = makeLocatorOf();
  const locatorOf = (el: Element, options?: LookUpOptions): Locator | undefined => {
    try {
      return rules.locatorOf(el, options);
    } catch {
      return undefined; // a page that changed what the rules need. The action is kept, and the browser test says what is missing
    }
  };
  const findAgain = (el: Element): FoundAgain => {
    try {
      const { locator, ways } = rules.describe(el);
      return { locator, ...(ways.length === 0 ? {} : { ways }) };
    } catch {
      return { locator: locatorOf(el) };
    }
  };
  const note = (kind: PageEvent['kind'], more: Noted, at = Date.now()): void => {
    const event: PageEvent = { at: new Date(at).toISOString(), page: location.href, kind, ...more };
    events.push(event);
  };
  const describe = (el: AnyElement, { locator, ways }: FoundAgain = findAgain(el)): Described => ({ element: { tag: el.localName, name: nameOf(el) }, ref: refOf(el), ...(locator === undefined ? {} : { locator }), ...(ways === undefined ? {} : { ways }) });
  const noteElement = (kind: PageEvent['kind'], el: AnyElement, more: Noted, { at, found }: { at?: number | undefined; found?: FoundAgain | undefined } = {}): void => note(kind, { ...describe(el, found), ...more }, at);

  // Also those inside open shadow roots, which a search of the document does not enter.
  const notePasswords = (root: Document | ShadowRoot = document): void => root.querySelectorAll('*').forEach((el: AnyElement) => {
    if (el.type === 'password') passwords.add(el);
    if (el.shadowRoot) notePasswords(el.shadowRoot);
  });
  const isPassword = (el: AnyElement): boolean => el.type === 'password' || passwords.has(el) || /password/i.test(toText(el.autocomplete ?? '')) || PASSWORD_NAME.test(toText(el.name)) || PASSWORD_NAME.test(el.id);

  // A click in an embedded frame is not seen here. The page only notices that the frame now has the focus.
  const noteFrame = (): void => {
    const focused = document.activeElement?.localName === 'iframe' ? document.activeElement : null;
    if (focused !== null && focused !== frame) note('frame', { element: { tag: 'iframe', name: nameOf(focused) }, ref: refOf(focused) });
    frame = focused;
  };

  // `path` is the element that was hit and all those around it.
  const usedIn = (path: Element[]): Element | undefined => path.find((node) => node.matches(USED)) ?? path.find((node) => node instanceof HTMLElement);
  const pathOf = (event: Event): Element[] => event.composedPath().filter((node) => node instanceof Element);
  // ponytail: a closed shadow root cannot be seen from outside. An element of the page's own making that was hit
  // itself and shows no root has one, most likely. A closed root on a plain <div> goes unnoticed.
  const isHostIn = (path: Element[]): boolean => {
    const hit = there(path[0], 'the element that was hit');
    return hit.localName.includes('-') && hit.shadowRoot === null && hit === usedIn(path);
  };
  const isWholePage = (el: Element | undefined): el is undefined | HTMLHtmlElement | HTMLBodyElement => !el || el.matches('html, body');
  // After a click on a label the browser clicks its field too.
  const isLabel = (el: Element): el is HTMLLabelElement & { control: AnyElement } => el.matches('label') && 'control' in el && Boolean(el.control);

  // Many components act on the press: a list that opens, an option that is gone before the button is up, a tab that is
  // drawn anew. What was pressed is therefore described right here, before the page acts on it.
  const onPress = (event: Event): void => {
    press = null;
    keepTyped();
    if (!event.isTrusted || !isPointer(event) || !event.isPrimary || event.button !== 0) return;
    const at = Date.now();
    notePasswords();
    const path = pathOf(event);
    const el = usedIn(path);
    if (isWholePage(el)) return;
    press = { el, at, x: event.clientX, y: event.clientY, isMouse: event.pointerType === 'mouse', isHost: isHostIn(path), seen: describe(isLabel(el) ? el.control : el), hasMoved: false, isDone: false };
  };
  const forgetPress = (): void => { press = null; };
  const notePress = ({ seen, isHost, at }: Press): void => note('click', { ...seen, ...(isHost ? { isHost } : {}) }, at);

  // A press that was released in its place but got no click of its own: the page changed under the mouse.
  const isChosen = ({ el, hasMoved }: Press): boolean => !hasMoved && el.matches(USED) && !el.matches(BY_CHANGE) && !isLabel(el) && !el.matches(':disabled, [aria-disabled="true"]');

  // A label whose click the page took for itself: its field gets neither a click nor a change.
  const isTakenLabel = ({ el, labelClick }: Press): boolean => isLabel(el) && labelClick?.defaultPrevented === true && !el.control.disabled;

  // The browser sends the click, if there is one, right after this event and before any timer. After a tap it can take longer.
  const onRelease = (event: Event): void => {
    if (press === null || !event.isTrusted || !isPointer(event)) return;
    const released = press;
    released.hasMoved = Math.hypot(event.clientX - released.x, event.clientY - released.y) > SLOP_PX;
    setTimeout(() => {
      if (press !== released) return;
      press = null;
      if (!released.isDone && ((released.isMouse && isChosen(released)) || isTakenLabel(released))) notePress(released);
    }, released.isMouse ? 0 : TAP_MS);
  };

  const onClick = (event: Event): void => {
    if (!event.isTrusted) return;
    if (press === null) notePasswords();
    const path = pathOf(event);
    const el = usedIn(path);
    if (press !== null && el && isLabel(el)) press.labelClick = event;
    if (el && (el.matches(BY_CHANGE) || isLabel(el))) return;
    const pressed = press?.isDone ? null : press;
    if (pressed === null) {
      if (!isWholePage(el)) noteElement('click', el, isHostIn(path) ? { isHost: true } : {});
      return;
    }
    pressed.isDone = true;
    const isSelecting = pressed.hasMoved && !pressed.el.matches(USED) && String(getSelection()) !== '';
    if (el === pressed.el) {
      if (!isSelecting) notePress(pressed);
    } else if (isWholePage(el) || el.contains(pressed.el)) { // released over something else, so the click is on what is around both
      if (isChosen(pressed)) notePress(pressed);
      else if (!pressed.hasMoved && !isWholePage(el)) noteElement('click', el, {}, { at: pressed.at });
    } else {
      noteElement('click', el, isHostIn(path) ? { isHost: true } : {}, { at: pressed.at });
    }
  };

  // A page can put another text in place of what was typed: the name that was chosen, or nothing. Then there is no `change`.
  // When there is one after all, both become one action.
  const keepTyped = (): void => {
    if (typingIn === null) return;
    const since = typing.get(typingIn);
    if (since?.value === undefined || since.isKept || typingIn.value === since.value) return;
    typing.set(typingIn, { ...since, isKept: true });
    noteElement('fill', typingIn, { field: typingIn.name || typingIn.id, value: since.value }, since);
  };

  const onChange = (event: Event): void => {
    const [target] = event.composedPath();
    if (!event.isTrusted || !(target instanceof Element)) return;
    const el: AnyElement = target;
    if (!el.matches('input, select, textarea') || el.type === 'file') return;
    if (press !== null && el.matches(BY_CHANGE)) press.isDone = true;
    const field = el.name || el.id;
    keepTyped();
    const since = typing.get(el);
    typing.delete(el);
    const chosen = [...((hasOptions(el) ? el.selectedOptions : undefined) ?? [])].map(({ label }) => label.trim());
    if (el.matches('select')) noteElement('select', el, { field, value: chosen.join(', '), ...(el.multiple ? { values: chosen } : {}) });
    else if (el.type === 'checkbox' || el.type === 'radio') noteElement(el.checked ? 'check' : 'uncheck', el, {}, { at: press?.at });
    else noteElement('fill', el, { field, leftAt: new Date().toISOString(), ...(isPassword(el) ? { isPassword: true } : { value: since?.isKept ? since.value : el.value }) }, since);
  };

  // `change` comes when the field is left. The time of the first key is kept, for the calls a page makes while you type,
  // and the locator of then, before the page shows anything about what is typed.
  // `change` also stays inside a shadow root, where the window does not get it. `input` comes out, so it shows the root.
  const onInput = (event: Event): void => {
    const [target] = event.composedPath();
    if (!event.isTrusted || !(target instanceof Element)) return;
    const el: AnyElement = target;
    if (el.type === 'password') passwords.add(el);
    if (!el.matches(BY_CHANGE)) {
      const since = typing.get(el) ?? { at: Date.now(), found: findAgain(el) };
      typing.set(el, { at: since.at, found: since.found, ...(isPassword(el) ? {} : { value: el.value }) });
      typingIn = el;
    }
    const root = el.getRootNode();
    if (root === document || watchedRoots.has(root)) return;
    watchedRoots.add(root);
    on(root, 'change', onChange);
  };

  const onPageHide = (): void => {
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

  on(window, 'pointerdown', onPress);
  on(window, 'pointerup', onRelease);
  for (const type of ['pointercancel', 'dragstart', 'contextmenu']) on(window, type, forgetPress);
  on(window, 'click', onClick);
  on(window, 'input', onInput);
  on(window, 'change', onChange);
  on(window, 'focusout', (event) => {
    keepTyped();
    const [target] = event.composedPath();
    if (target !== undefined) typing.delete(target);
  });
  on(window, 'blur', (event) => { if (event.target === window) setTimeout(noteFrame); });
  on(window, 'pagehide', onPageHide);
  on(window, 'pageshow', (event) => { if ('persisted' in event && event.persisted) note('open', { isBack: true }); });

  // For a test of the locator rules: what a click on `el` would be noted for. `options` are those of the rules.
  const lookUp = (el: Element, options?: LookUpOptions): ReturnType<Running['lookUp']> => {
    const path: Element[] = [];
    for (let node: Element | null = el; node !== null; node = node.parentElement ?? hostOf(node) ?? null) path.push(node);
    const used = there(usedIn(path), 'an element that can be used');
    const element = isLabel(used) ? used.control : used;
    return { element, locator: locatorOf(element, options), ...(options?.hasWays ? { ways: findAgain(element).ways ?? [] } : {}) };
  };

  const take = (isLastTime: boolean): unknown[] => {
    readAt = Date.now();
    noteFrame();
    keepTyped();
    const unread = [...takeStored(), ...events];
    events = [];
    if (isLastTime) stop();
    return unread;
  };

  notePasswords();
  frame = document.activeElement?.localName === 'iframe' ? document.activeElement : null;
  // The time this page began to load, so that its first calls come after it. Rounded up, so that it is always after the
  // click that loaded the page. Not performance.timeOrigin: that clock drifts from Date.now() when the computer sleeps.
  const [navigation]: (PerformanceEntry & { type?: unknown })[] = performance.getEntriesByType('navigation');
  const isBack = navigation?.type === 'back_forward';
  note('open', isBack ? { isBack } : {}, Math.max(startedAt, Date.now() + 1 - Math.floor(performance.now())));
  const slot: Running = { startedAt, take, stop, lookUp };
  Object.defineProperty(window, SLOT, { value: slot, configurable: true });
  return take(false);
}

/** The expression that the panel evaluates in the page. See `recorder` for the options. */
export const recorderCall = (options: RecorderOptions): string => `(${recorder})(${JSON.stringify({ ...options, passwordNames: PASSWORD_FIELD.source })}, ${locatorRules})`;

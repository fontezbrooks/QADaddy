// The recorder of clicks. `recorder` is sent to the page as text, so it uses nothing from outside itself.
// It writes down events: { at, page, kind, element: { tag, name }, locator, ref, ... }. actions.js makes the actions of them.
// What is typed into a password field is never read: the event says `isPassword` and has no value.
import { PASSWORD_FIELD } from './codegen.ts';

/**
 * Makes `{ locatorOf, describe }`. `locatorOf(element)` says how Playwright finds the element again: { by, name, role, nth, of }. `by` is the first
 * of testid, role, label, placeholder, text and css that finds this one element and no other. `nth` (from 0) is there only
 * when none does, and `of` is how many there were. `isShown` says that a hidden copy looks like it too, which does not count. `describe(element)` adds its `ways`, see waysOf(). Sent to the page as text too. With `hasTestIds` false it answers as if the page had no test ids.
 * Roles, names and texts are read the way Playwright 1.66 reads them, since a name that differs finds nothing. Left out:
 * names inside a table, figure or fieldset, and `aria-owns`. What is in a field was typed, so no name that holds it is used.
 */
function locatorRules() {
  const TYPED = '\0'; // stands for what is in a field. No name on a page has it
  const MAX_NAME = 100;
  const RECORD_ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/i; // another run has another one
  const PLAIN_ID = /^[a-z]+([_-][a-z]+)*$/i; // not "radix-12" or "a8f3": those change with each build or load
  const words = (text) => text.split(' ');

  const VALID_ROLES = words('alert alertdialog application article banner blockquote button caption cell checkbox code columnheader combobox complementary contentinfo definition deletion dialog directory document emphasis feed figure form generic grid gridcell group heading img insertion link list listbox listitem log main mark marquee math meter menu menubar menuitem menuitemcheckbox menuitemradio navigation none note option paragraph presentation progressbar radio radiogroup region row rowgroup rowheader scrollbar search searchbox separator slider spinbutton status strong subscript superscript switch tab table tablist tabpanel term textbox time timer toolbar tooltip tree treegrid treeitem');
  const TAG_ROLES = {
    article: 'article', aside: 'complementary', blockquote: 'blockquote', button: 'button', datalist: 'listbox', details: 'group', dialog: 'dialog', fieldset: 'group', figure: 'figure', h1: 'heading', h2: 'heading',
    h3: 'heading', h4: 'heading', h5: 'heading', h6: 'heading', hr: 'separator', main: 'main', math: 'math', meter: 'meter', nav: 'navigation', optgroup: 'group', option: 'option', output: 'status', progress: 'progressbar', search: 'search', svg: 'img', textarea: 'textbox',
  };
  const INPUT_ROLES = { button: 'button', submit: 'button', reset: 'button', image: 'button', file: 'button', checkbox: 'checkbox', radio: 'radio', number: 'spinbutton', range: 'slider', search: 'searchbox' };
  // Roles named by what is in the element, and those whose content is no part of the name of an element around them.
  const NAMED_BY_CONTENT = words('button cell checkbox columnheader gridcell heading link menuitem menuitemcheckbox menuitemradio option radio row rowheader switch tab tooltip treeitem');
  const NOT_IN_A_NAME = words('alert alertdialog application article banner blockquote complementary dialog directory document feed figure form generic grid group img log main marquee math menubar navigation note radiogroup search separator status tablist tabpanel timer toolbar tree treegrid');
  const FIELD_ROLES = words('textbox searchbox combobox listbox progressbar scrollbar slider spinbutton meter');
  const FOUND_BY_ROLE = [...NAMED_BY_CONTENT.filter((role) => !['row', 'columnheader', 'rowheader', 'tooltip'].includes(role)), 'textbox', 'searchbox', 'combobox', 'listbox', 'slider', 'spinbutton', 'img'];
  const FOCUSABLE = 'a[href], area[href], button, details, input, select, textarea, [tabindex]';

  const plain = (text) => text.replace(/[\u200b\u00ad]/g, '').trim().replace(/\s+/g, ' ');
  const attribute = (el, name) => el.getAttribute(name) ?? '';
  const isOneOf = (el, ...tags) => tags.includes(el.localName);
  const parentOf = (el) => el.assignedSlot ?? el.parentElement ?? el.getRootNode().host ?? null;

  // A focus or an aria- attribute says that an element is more than a decoration.
  const isMeant = (el) => (el.matches(FOCUSABLE) && !el.disabled) || el.getAttributeNames().some((name) => name.startsWith('aria-'));
  const isPlainRole = (role) => role === 'none' || role === 'presentation';
  const tagRole = (el) => {
    if (isOneOf(el, 'a', 'area')) return el.hasAttribute('href') ? 'link' : '';
    if (isOneOf(el, 'input')) return el.type === 'hidden' ? '' : el.list && /^(text|search|email|tel|url)$/.test(el.type) ? 'combobox' : INPUT_ROLES[el.type] ?? 'textbox';
    if (isOneOf(el, 'select')) return el.multiple || el.size > 1 ? 'listbox' : 'combobox';
    if (isOneOf(el, 'img')) return el.getAttribute('alt') === '' && !el.title && !isMeant(el) ? 'presentation' : 'img';
    if (!isOneOf(el, 'td')) return TAG_ROLES[el.localName] ?? '';
    const table = el.closest('table');
    const tableRole = table === null ? '' : roleOf(table);
    return isPlainRole(tableRole) ? tableRole : /grid$/.test(tableRole) ? 'gridcell' : 'cell';
  };
  const roleOf = (el) => {
    const given = words(attribute(el, 'role').toLowerCase()).find((role) => VALID_ROLES.includes(role));
    return given === undefined || (isPlainRole(given) && isMeant(el)) ? tagRole(el) : given;
  };

  const isDrawn = (el) => el.checkVisibility() && getComputedStyle(el).visibility === 'visible';
  const isCode = (el) => el.matches('style, script, noscript, template');
  // Hidden from a screen reader.
  const isHidden = (el) => {
    if (isCode(el)) return true;
    if (!isOneOf(el, 'slot')) {
      if (getComputedStyle(el).display === 'contents') return ![...el.childNodes].some((child) => (child.nodeType === Node.TEXT_NODE ? child.data.trim() !== '' : child.nodeType === Node.ELEMENT_NODE && !isHidden(child)));
      if (!isDrawn(isOneOf(el, 'option') ? el.closest('select') ?? el : el)) return true;
    }
    for (let node = el; node !== null; node = parentOf(node)) {
      if (attribute(node, 'aria-hidden').toLowerCase() === 'true' || (node.parentElement?.shadowRoot && !node.assignedSlot)) return true;
    }
    return false;
  };

  // ---------- the accessible name ----------

  const labelledBy = (el) => attribute(el, 'aria-labelledby').split(/\s+/).filter(Boolean).flatMap((id) => el.getRootNode().getElementById?.(id) ?? []);

  // The text a style sheet puts before or after the content: an icon of a font, a star.
  const drawnText = (el, pseudo) => {
    const { content, display, visibility } = getComputedStyle(el, pseudo);
    if (content === 'none' || content === 'normal' || display === 'none' || visibility === 'hidden') return '';
    const TEXT = /"((?:[^"\\]|\\.)*)"|attr\(([\w-]+)\)/g;
    const spoken = content.replace(/^.*\/\s*(?=["a])/, '');
    if (spoken.replace(TEXT, '').trim() !== '') return '';
    const text = [...spoken.matchAll(TEXT)].map(([, quoted, name]) => (name === undefined ? quoted.replace(/\\(.)/g, '$1') : attribute(el, name))).join('');
    return display === 'inline' ? text : ` ${text} `;
  };

  // `how`: { part, isReferred, isHiddenOk, seen }. `part` is '' for the element that is named, 'content' inside it, and
  // 'label' in a label or in what aria-labelledby points to, where any text counts.
  const contentName = (el, how) => {
    if (el.isContentEditable) return TYPED;
    const isShown = (text) => how.isHiddenOk || !((el.shadowRoot && !text.assignedSlot) || (isOneOf(el, 'details') && !el.open));
    const nameOfNode = (node) => {
      if (node.nodeType === Node.TEXT_NODE) return isShown(node) ? node.data : '';
      if (node.nodeType !== Node.ELEMENT_NODE) return '';
      const name = nameOf(node, how);
      return getComputedStyle(node).display === 'inline' && !isOneOf(node, 'br') ? name : ` ${name} `;
    };
    const slotted = isOneOf(el, 'slot') ? el.assignedNodes() : [];
    const nodes = slotted.length > 0 ? slotted : [...el.childNodes, ...(el.shadowRoot?.childNodes ?? [])].filter((node) => !node.assignedSlot);
    return [drawnText(el, '::before'), ...nodes.map(nameOfNode), drawnText(el, '::after')].join('');
  };

  const nameFromLabels = (el, seen) => {
    seen.add(el); // what is in the field itself is no part of its name
    const labels = [...(el.labels ?? [])];
    return labels.length === 0 ? null : labels.map((label) => nameOf(label, { part: 'label', isHiddenOk: isHidden(label), seen })).filter(Boolean).join(' ');
  };

  // The name HTML gives an element, or null when that is its content.
  const htmlName = (el, seen) => {
    const { title } = el;
    if (isOneOf(el, 'input') && /^(button|submit|reset)$/.test(el.type)) return el.value.trim() ? el.value : { submit: 'Submit', reset: 'Reset' }[el.type] ?? title;
    if (isOneOf(el, 'input', 'button', 'select', 'textarea')) {
      const fromLabels = nameFromLabels(el, seen);
      if (fromLabels !== null || isOneOf(el, 'button')) return fromLabels;
      if (el.type === 'file') return 'Choose File';
      if (el.type === 'image') return el.alt || title || 'Submit';
      return title || (/^(text|password|number|search|tel|email|url|textarea)$/.test(el.type) ? attribute(el, 'placeholder') : '');
    }
    if (isOneOf(el, 'img', 'area')) return el.alt || title;
    if (isOneOf(el, 'option', 'optgroup')) return attribute(el, 'label') || null;
    const drawing = isOneOf(el, 'svg') || el.ownerSVGElement ? [...el.children].find((child) => isOneOf(child, 'title')) : undefined;
    return drawing?.textContent ?? null;
  };

  const nameOf = (el, how) => {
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
    if (given !== null && !(isPlain && label.trim() === '')) return given;
    const isByContent = NAMED_BY_CONTENT.includes(role) || isOneOf(el, 'summary') || part === 'label' || (part === 'content' && !NOT_IN_A_NAME.includes(role));
    const content = isByContent ? contentName(el, { ...how, part: part || 'content' }) : '';
    return (part === '' ? content.trim() : content) || (isPlain ? '' : attribute(el, 'title'));
  };
  const accessibleName = (el) => plain(nameOf(el, { part: '', seen: new Set() }));

  // ---------- which element ----------

  // All elements, also those in open shadow roots.
  const everything = (root = document) => {
    const found = [...root.querySelectorAll('*')];
    return [...found, ...found.flatMap((el) => (el.shadowRoot ? everything(el.shadowRoot) : []))];
  };
  // Some pages keep a copy of a list that nobody can use, from another tab or the page before. CSS takes it for visible.
  const isCopy = (el) => el.closest('[aria-hidden="true"], [inert]') !== null || (el.getRootNode().host !== undefined && isCopy(el.getRootNode().host));

  // A checkbox that is drawn with CSS is often hidden, or lies under the drawing. Playwright clicks only what it can hit.
  const reachable = (el) => {
    const [label] = el.matches('input[type="checkbox"], input[type="radio"]') ? el.labels : [];
    if (label === undefined) return el;
    const { left, top, width, height } = el.getBoundingClientRect();
    const hit = el.getRootNode().elementFromPoint(left + width / 2, top + height / 2); // null outside the window
    return width > 0 && height > 0 && (hit === null || hit === el) ? el : label;
  };

  // Selectors that do not depend on the place of the element, as { name, isFound }, the ones on the element itself first.
  // An address with a query is not used: it can hold a token.
  const selectorsOf = (el) => {
    const tag = CSS.escape(el.localName);
    const having = (names, start = '') => names.filter((name) => attribute(el, name) !== '').map((name) => `${start}[${name}=${JSON.stringify(attribute(el, name))}]`);
    const value = /^(radio|checkbox)$/.test(el.type) ? having(['value']).join('') : '';
    const own = [...having(['data-test', 'data-test-id', 'data-qa', 'data-cy']), ...(PLAIN_ID.test(el.id) ? [`#${el.id}`] : []), ...having(['name'], tag).map((selector) => selector + value), ...having(['href'], tag).filter((selector) => !selector.includes('?'))];
    const around = el.parentElement?.closest('[id]');
    // For Playwright the inside of a shadow root is inside the element that has it.
    const isAround = (other) => other !== null && (other.id === around.id || isAround(parentOf(other)));
    return [
      ...own.map((selector) => ({ name: selector, isFound: (other) => other.matches(selector) })),
      ...(around && PLAIN_ID.test(around.id) ? [...own, tag] : []).map((selector) => ({ name: `#${around.id} ${selector}`, isFound: (other) => other.matches(selector) && isAround(parentOf(other)) })),
    ];
  };

  // The shortest way down to the element by tags and places.
  const pathTo = (el, isOnlyOne) => {
    let path = '';
    for (let node = el; node !== null; node = node.parentElement) {
      const alike = [...(node.parentNode?.children ?? [])].filter(({ localName }) => localName === node.localName);
      const step = PLAIN_ID.test(node.id) ? `#${node.id}` : `${CSS.escape(node.localName)}${alike.length > 1 ? `:nth-of-type(${alike.indexOf(node) + 1})` : ''}`;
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
  const kindOf = (row) => (ROW_ROLE.test(attribute(row, 'role')) ? `[role="${attribute(row, 'role')}"]` : row.localName);
  // The words in a text that can be the id of a record, also inside "room-<id>-delete". Which of them are, the answers tell.
  const UUID = /[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi;
  const idsIn = (text) => [
    ...text.match(UUID) ?? [],
    ...[...text.replace(UUID, ' ').split(/[^\w.~:+=-]+/), ...text.replace(UUID, ' ').split(/[^A-Za-z0-9]+/)].filter((word) => /^\d{6,}$/.test(word) || (word.length >= 12 && /\d/.test(word) && /[a-z]/i.test(word))),
  ];
  // The attributes that can hold an id. Not `value`: that can be typed.
  const idAttributes = (node) => node.getAttributeNames().filter((name) => /^(id|href|data-[\w-]+)$/.test(name)).map((name) => [name, attribute(node, name)]);

  const search = (used, { hasTestIds = true } = {}) => {
    const elements = everything();
    const el = reachable(used);
    const texts = new Map();
    // All text in an element, hidden or not, as getByText and getByLabel read it.
    const rawText = (node) => {
      if (node.nodeType === Node.TEXT_NODE) return node.data;
      if (texts.has(node)) return texts.get(node);
      const read = () => {
        if (node.matches?.('script, noscript, style, head, head *')) return '';
        // React keeps what is typed into a text area in its content too.
        if (node.isContentEditable || (node.matches?.('textarea') && node.value !== '')) return TYPED;
        if (node.matches?.('input')) return /^(submit|button|reset)$/.test(node.type) ? node.value : '';
        return [...node.childNodes, ...(node.shadowRoot ? [node.shadowRoot] : [])].filter(({ nodeType }) => nodeType !== Node.COMMENT_NODE).map(rawText).join('');
      };
      texts.set(node, read());
      return texts.get(node);
    };
    const textOf = (node) => plain(rawText(node));
    const isInnermost = (node, text) => ![...node.children, ...(node.shadowRoot ? [node.shadowRoot] : [])].some((child) => textOf(child) === text);
    const labelsOf = (node) => {
      const named = labelledBy(node);
      if (named.length > 0) return named.map(textOf);
      return attribute(node, 'aria-label').trim() ? [plain(attribute(node, 'aria-label'))] : [...(node.labels ?? [])].map(textOf);
    };

    /**
     * The elements that look alike, as { found, shown }. Hidden copies do not count, and `shown` is then { isShown: true }. When
     * the one that is looked for stands in a hidden part itself, all of them count: some pages mark a part wrongly.
     */
    const lookAlikes = (isAlike, isWanted) => {
      const all = elements.filter(isAlike);
      const usable = all.filter((other) => !isCopy(other));
      return usable.length < all.length && usable.some(isWanted) ? { found: usable, shown: { isShown: true } } : { found: all, shown: {} };
    };

    const role = el.type === 'password' ? '' : roleOf(el); // HTML gives a password field no role
    const candidates = [
      { by: 'testid', name: attribute(el, 'data-testid'), isFound: (other, name) => attribute(other, 'data-testid') === name },
      { by: 'role', role, name: FOUND_BY_ROLE.includes(role) ? accessibleName(el) : '', isFound: (other, name) => roleOf(other) === role && accessibleName(other) === name },
      { by: 'label', name: labelsOf(el)[0] ?? '', isFound: (other, name) => labelsOf(other).includes(name) },
      { by: 'placeholder', name: attribute(el, 'placeholder'), isFound: (other, name) => attribute(other, 'placeholder') === name },
      { by: 'text', name: textOf(el), isFound: (other, name) => textOf(other) === name && isInnermost(other, name) },
      ...selectorsOf(el).map((selector) => ({ by: 'css', ...selector })),
    ].filter(({ by, name }) => hasTestIds || (by !== 'testid' && !/\[data-/.test(name)))
      .filter(({ name }) => name !== '' && name.length <= MAX_NAME && !name.includes(TYPED) && !RECORD_ID.test(name));

    const locatorOf = () => {
      let numbered = null;
      for (const { isFound, ...locator } of candidates) {
        // getByText finds the innermost element with the words. A click on that is a click on the one around it.
        const isWanted = (other) => other === el || (locator.by === 'text' && el.contains(other));
        const { found, shown } = lookAlikes((other) => isFound(other, locator.name), isWanted);
        const at = found.findIndex(isWanted);
        if (at !== -1 && found.length === 1) return { ...locator, ...shown };
        if (at !== -1) numbered ??= { ...locator, nth: at, of: found.length, ...shown };
      }
      if (numbered !== null) return numbered;
      const matching = (selector) => lookAlikes((other) => other.matches(selector), (other) => other === el);
      const name = pathTo(el, (selector) => matching(selector).found.length === 1);
      const { found, shown } = matching(name);
      return { by: 'css', name, ...(found.length === 1 ? {} : { nth: found.indexOf(el), of: found.length }), ...shown };
    };

    const holds = (node, { kind, in: place, isOwn, id }) => node.matches(kind) && (place === 'text' ? rawText(node).includes(id)
      : (isOwn ? [node] : [...node.querySelectorAll(`[${place}]`)]).some((one) => attribute(one, place).includes(id)));
    const idsOf = (row) => {
      const kind = kindOf(row);
      const isRow = row.matches(ROW);
      const own = isRow ? [...row.querySelectorAll('*')].filter((node) => node.parentElement?.closest(ROW) === row) : []; // not in a row in this row
      const texts = (isRow ? [row, ...own] : []).filter((node) => !node.isContentEditable).flatMap((node) => [...node.childNodes]).filter((node) => node.nodeType === Node.TEXT_NODE);
      const found = [
        ...idAttributes(row).flatMap(([name, value]) => idsIn(value).map((id) => ({ kind, in: name, isOwn: true, id }))),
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
    const waysOf = () => {
      const isUsed = el.matches(FOCUSABLE) || FOUND_BY_ROLE.includes(role) || isOneOf(el, 'summary', 'label');
      const target = isUsed && role !== 'cell' && role !== 'gridcell' ? el : el.closest('td, [role="cell"], [role="gridcell"]') ?? el; // the words in a cell are the record's
      const isNamed = isUsed && target === el && role !== 'cell' && role !== 'gridcell';
      const levels = [];
      for (let node = target; node !== null && levels.length < MAX_ROWS; node = node.parentElement) {
        const ids = node.matches(ROW) || idAttributes(node).some(([, value]) => idsIn(value).length > 0) ? idsOf(node) : [];
        if (ids.length > 0) levels.push({ node, ids });
      }
      const wayOf = (row, rows) => {
        const outer = rows.length === 1 ? null : elements.filter((node) => holds(node, rows[0]));
        const { found: last, shown } = lookAlikes((node) => holds(node, rows.at(-1)) && (outer === null || outer.some((other) => other !== node && other.contains(node))), (node) => node === row);
        if (!last.includes(row)) return [];
        const marked = [...rows.slice(0, -1), { ...rows.at(-1), ...shown }]; // what is in a hidden row is hidden too
        if (row === target) return last.length === 1 ? [{ rows: marked }] : [];
        const steps = [];
        for (let node = target; node !== row; node = node.parentElement) steps.unshift(`${CSS.escape(node.localName)}:nth-of-type(${[...node.parentNode.children].filter(({ localName }) => localName === node.localName).indexOf(node) + 1})`);
        const path = steps.join(' > ');
        for (const { isFound, ...locator } of [...(isNamed ? candidates : []), { by: 'css', name: path, isFound: (other) => other.matches(path) }]) {
          const isWanted = (other) => other === target || (locator.by === 'text' && target.contains(other));
          const { found, shown: own } = lookAlikes((other) => isFound(other, locator.name) && last.some((one) => one !== other && one.contains(other)), isWanted);
          if (found.length === 1 && isWanted(found[0])) return [{ rows: marked, locator: { ...locator, ...own } }];
        }
        return [];
      };
      const single = levels.flatMap(({ node, ids }) => ids.flatMap((id) => wayOf(node, [id]).map((way) => ({ id, way }))));
      const isAlone = (id) => single.some((one) => one.id === id);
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
function recorder({ startedAt, isLast = false, passwordNames }, makeLocatorOf) {
  const SLOT = Symbol.for('QADaddy recorder');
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
  const typing = new WeakMap(); // field -> { at, found } at the first key, and { value } at the last one
  let typingIn = null;
  const passwords = new WeakSet(); // fields that were of the type password: a "show" button changes that
  const watchedRoots = new WeakSet();
  let press = null; // the last press of the mouse button: { el, at, x, y, isMouse, isHost, seen, hasMoved, labelClick, isDone }
  let events = takeStored();
  let readAt = Date.now();
  let frame = null;

  // A question of the browser holds the page until it is answered. Only which button was pressed is noted, no text.
  const asking = ['alert', 'confirm', 'prompt'].map((type) => {
    const ask = window[type];
    const asked = (...texts) => {
      const answer = ask.apply(window, texts);
      note('dialog', { type, isAccepted: answer !== false && answer !== null });
      return answer;
    };
    window[type] = asked;
    return () => { if (window[type] === asked) window[type] = ask; };
  });

  const stop = () => {
    asking.forEach((putBack) => putBack());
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
  const rules = makeLocatorOf();
  const locatorOf = (el, options) => {
    try {
      return rules.locatorOf(el, options);
    } catch {
      return undefined; // a page that changed what the rules need. The action is kept, and the browser test says what is missing
    }
  };
  const findAgain = (el) => {
    try {
      const { locator, ways } = rules.describe(el);
      return { locator, ...(ways.length === 0 ? {} : { ways }) };
    } catch {
      return { locator: locatorOf(el) };
    }
  };
  const note = (kind, more, at = Date.now()) => events.push({ at: new Date(at).toISOString(), page: location.href, kind, ...more });
  const describe = (el, { locator, ways } = findAgain(el)) => ({ element: { tag: el.localName, name: nameOf(el) }, ref: refOf(el), ...(locator === undefined ? {} : { locator }), ...(ways === undefined ? {} : { ways }) });
  const noteElement = (kind, el, more, { at, found } = {}) => note(kind, { ...describe(el, found), ...more }, at);

  // Also those inside open shadow roots, which a search of the document does not enter.
  const notePasswords = (root = document) => root.querySelectorAll('*').forEach((el) => {
    if (el.type === 'password') passwords.add(el);
    if (el.shadowRoot) notePasswords(el.shadowRoot);
  });
  const isPassword = (el) => el.type === 'password' || passwords.has(el) || /password/i.test(el.autocomplete ?? '') || PASSWORD_NAME.test(el.name) || PASSWORD_NAME.test(el.id);

  // A click in an embedded frame is not seen here. The page only notices that the frame now has the focus.
  const noteFrame = () => {
    const focused = document.activeElement?.localName === 'iframe' ? document.activeElement : null;
    if (focused !== null && focused !== frame) note('frame', { element: { tag: 'iframe', name: nameOf(focused) }, ref: refOf(focused) });
    frame = focused;
  };

  // `path` is the element that was hit and all those around it.
  const usedIn = (path) => path.find((node) => node.matches(USED)) ?? path.find((node) => node instanceof HTMLElement);
  const pathOf = (event) => event.composedPath().filter((node) => node instanceof Element);
  // ponytail: a closed shadow root cannot be seen from outside. An element of the page's own making that was hit
  // itself and shows no root has one, most likely. A closed root on a plain <div> goes unnoticed.
  const isHostIn = (path) => path[0].localName.includes('-') && path[0].shadowRoot === null && path[0] === usedIn(path);
  const isWholePage = (el) => !el || el.matches('html, body');
  // After a click on a label the browser clicks its field too.
  const isLabel = (el) => el.matches('label') && Boolean(el.control);

  // Many components act on the press: a list that opens, an option that is gone before the button is up, a tab that is
  // drawn anew. What was pressed is therefore described right here, before the page acts on it.
  const onPress = (event) => {
    press = null;
    keepTyped();
    if (!event.isTrusted || !event.isPrimary || event.button !== 0) return;
    const at = Date.now();
    notePasswords();
    const path = pathOf(event);
    const el = usedIn(path);
    if (isWholePage(el)) return;
    press = { el, at, x: event.clientX, y: event.clientY, isMouse: event.pointerType === 'mouse', isHost: isHostIn(path), seen: describe(isLabel(el) ? el.control : el), hasMoved: false, isDone: false };
  };
  const forgetPress = () => { press = null; };
  const notePress = ({ seen, isHost, at }) => note('click', { ...seen, ...(isHost ? { isHost } : {}) }, at);

  // A press that was released in its place but got no click of its own: the page changed under the mouse.
  const isChosen = ({ el, hasMoved }) => !hasMoved && el.matches(USED) && !el.matches(BY_CHANGE) && !isLabel(el) && !el.matches(':disabled, [aria-disabled="true"]');

  // A label whose click the page took for itself: its field gets neither a click nor a change.
  const isTakenLabel = ({ el, labelClick }) => isLabel(el) && labelClick?.defaultPrevented === true && !el.control.disabled;

  // The browser sends the click, if there is one, right after this event and before any timer. After a tap it can take longer.
  const onRelease = (event) => {
    if (press === null || !event.isTrusted) return;
    const released = press;
    released.hasMoved = Math.hypot(event.clientX - released.x, event.clientY - released.y) > SLOP_PX;
    setTimeout(() => {
      if (press !== released) return;
      press = null;
      if (!released.isDone && ((released.isMouse && isChosen(released)) || isTakenLabel(released))) notePress(released);
    }, released.isMouse ? 0 : TAP_MS);
  };

  const onClick = (event) => {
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
  const keepTyped = () => {
    const since = typingIn === null ? undefined : typing.get(typingIn);
    if (since?.value === undefined || since.isKept || typingIn.value === since.value) return;
    typing.set(typingIn, { ...since, isKept: true });
    noteElement('fill', typingIn, { field: typingIn.name || typingIn.id, value: since.value }, since);
  };

  const onChange = (event) => {
    const [el] = event.composedPath();
    if (!event.isTrusted || !(el instanceof Element) || !el.matches('input, select, textarea') || el.type === 'file') return;
    if (press !== null && el.matches(BY_CHANGE)) press.isDone = true;
    const field = el.name || el.id;
    keepTyped();
    const since = typing.get(el);
    typing.delete(el);
    const chosen = [...(el.selectedOptions ?? [])].map(({ label }) => label.trim());
    if (el.matches('select')) noteElement('select', el, { field, value: chosen.join(', '), ...(el.multiple ? { values: chosen } : {}) });
    else if (el.type === 'checkbox' || el.type === 'radio') noteElement(el.checked ? 'check' : 'uncheck', el, {}, { at: press?.at });
    else noteElement('fill', el, { field, leftAt: new Date().toISOString(), ...(isPassword(el) ? { isPassword: true } : { value: since?.isKept ? since.value : el.value }) }, since);
  };

  // `change` comes when the field is left. The time of the first key is kept, for the calls a page makes while you type,
  // and the locator of then, before the page shows anything about what is typed.
  // `change` also stays inside a shadow root, where the window does not get it. `input` comes out, so it shows the root.
  const onInput = (event) => {
    const [el] = event.composedPath();
    if (!event.isTrusted || !(el instanceof Element)) return;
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

  on(window, 'pointerdown', onPress);
  on(window, 'pointerup', onRelease);
  for (const type of ['pointercancel', 'dragstart', 'contextmenu']) on(window, type, forgetPress);
  on(window, 'click', onClick);
  on(window, 'input', onInput);
  on(window, 'change', onChange);
  on(window, 'focusout', (event) => {
    keepTyped();
    typing.delete(event.composedPath()[0]);
  });
  on(window, 'blur', (event) => { if (event.target === window) setTimeout(noteFrame); });
  on(window, 'pagehide', onPageHide);
  on(window, 'pageshow', (event) => { if (event.persisted) note('open', { isBack: true }); });

  // For a test of the locator rules: what a click on `el` would be noted for. `options` are those of the rules.
  const lookUp = (el, options) => {
    const path = [];
    for (let node = el; node !== null; node = node.parentElement ?? node.getRootNode().host ?? null) path.push(node);
    const used = usedIn(path);
    const element = (used.matches('label') && used.control) || used;
    return { element, locator: locatorOf(element, options), ...(options?.hasWays ? { ways: findAgain(element).ways ?? [] } : {}) };
  };

  const take = (isLastTime) => {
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
  const isBack = performance.getEntriesByType('navigation')[0]?.type === 'back_forward';
  note('open', isBack ? { isBack } : {}, Math.max(startedAt, Date.now() + 1 - Math.floor(performance.now())));
  Object.defineProperty(window, SLOT, { value: { startedAt, take, stop, lookUp }, configurable: true });
  return take(false);
}

/** The expression that the panel evaluates in the page. See `recorder` for the options. */
export const recorderCall = (options) => `(${recorder})(${JSON.stringify({ ...options, passwordNames: PASSWORD_FIELD.source })}, ${locatorRules})`;

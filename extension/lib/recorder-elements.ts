// What an element of a page is: its role, its name for a screen reader, and whether it is hidden. `elementRules` is sent to the page as
// text, so it uses nothing from outside itself.

// What only some kinds of element have is `unknown` here, and checked where it is used: an element of the page's own making can
// have a `value` or a `name` of any kind. Kinds are told apart by localName, a selector or nodeType. Never by `instanceof`,
// which says no for an element of another frame.
export type AnyElement = Element &
  Readonly<
    Partial<
      Record<
        | "alt"
        | "autocomplete"
        | "checked"
        | "control"
        | "disabled"
        | "innerText"
        | "isContentEditable"
        | "labels"
        | "multiple"
        | "name"
        | "ownerSVGElement"
        | "selectedOptions"
        | "title"
        | "type"
        | "value",
        unknown
      >
    >
  >;
/** The element a tag name gives in HTML, or an element of that name for a tag that HTML does not have. */
type ElementOf<Tag extends string> = Tag extends keyof HTMLElementTagNameMap
  ? HTMLElementTagNameMap[Tag]
  : Element & { readonly localName: Tag };

/**
 * Makes the functions that read an element. Roles, names and texts are read the way Playwright 1.66 reads them, since a name that
 * differs finds nothing. Left out: names inside a table, figure or fieldset, and `aria-owns`. What is in a field was typed, so no name
 * that holds it is used.
 */
export const elementRules = () => {
  // stands for what is in a field. No name on a page has it
  const TYPED = "\0";
  const words = (text: string): string[] => text.split(" ");

  const VALID_ROLES = words(
    "alert alertdialog application article banner blockquote button caption cell checkbox code columnheader combobox complementary contentinfo definition deletion dialog directory document emphasis feed figure form generic grid gridcell group heading img insertion link list listbox listitem log main mark marquee math meter menu menubar menuitem menuitemcheckbox menuitemradio navigation none note option paragraph presentation progressbar radio radiogroup region row rowgroup rowheader scrollbar search searchbox separator slider spinbutton status strong subscript superscript switch tab table tablist tabpanel term textbox time timer toolbar tooltip tree treegrid treeitem"
  );
  const TAG_ROLES: Record<string, string> = {
    article: "article",
    aside: "complementary",
    blockquote: "blockquote",
    button: "button",
    datalist: "listbox",
    details: "group",
    dialog: "dialog",
    fieldset: "group",
    figure: "figure",
    h1: "heading",
    h2: "heading",
    h3: "heading",
    h4: "heading",
    h5: "heading",
    h6: "heading",
    hr: "separator",
    main: "main",
    math: "math",
    meter: "meter",
    nav: "navigation",
    optgroup: "group",
    option: "option",
    output: "status",
    progress: "progressbar",
    search: "search",
    svg: "img",
    textarea: "textbox",
  };
  const INPUT_ROLES: Record<string, string> = {
    button: "button",
    submit: "button",
    reset: "button",
    image: "button",
    file: "button",
    checkbox: "checkbox",
    radio: "radio",
    number: "spinbutton",
    range: "slider",
    search: "searchbox",
  };
  const BUTTON_NAMES: Record<string, string> = {
    submit: "Submit",
    reset: "Reset",
  };
  // Roles named by what is in the element, and those whose content is no part of the name of an element around them.
  const NAMED_BY_CONTENT = words(
    "button cell checkbox columnheader gridcell heading link menuitem menuitemcheckbox menuitemradio option radio row rowheader switch tab tooltip treeitem"
  );
  const NOT_IN_A_NAME = words(
    "alert alertdialog application article banner blockquote complementary dialog directory document feed figure form generic grid group img log main marquee math menubar navigation note radiogroup search separator status tablist tabpanel timer toolbar tree treegrid"
  );
  const FIELD_ROLES = words(
    "textbox searchbox combobox listbox progressbar scrollbar slider spinbutton meter"
  );
  const FOUND_BY_ROLE = [
    ...NAMED_BY_CONTENT.filter(
      (role) => !["row", "columnheader", "rowheader", "tooltip"].includes(role)
    ),
    "textbox",
    "searchbox",
    "combobox",
    "listbox",
    "slider",
    "spinbutton",
    "img",
  ];
  const FOCUSABLE =
    "a[href], area[href], button, details, input, select, textarea, [tabindex]";

  // ---------- what the page gives, for the compiler ----------

  // A value as a regular expression or a key reads it: as text.
  const toText = (value: unknown): string => `${value}`;
  // A value that a method of text is called on. Anything else fails as that call did, with a TypeError.
  const asText = (value: unknown): string => {
    if (typeof value === "string") {
      return value;
    }
    throw new TypeError(`Expected text, not ${typeof value}.`);
  };
  // A value that is there by construction. Should it not be, reading it failed before with a TypeError, and so does this.
  const there = <T>(value: T | null | undefined, what: string): T => {
    if (value === null || value === undefined) {
      throw new TypeError(`Expected ${what}.`);
    }
    return value;
  };
  const isText = (node: Node): node is Text => node.nodeType === Node.TEXT_NODE;
  const isElement = (node: Node): node is Element =>
    node.nodeType === Node.ELEMENT_NODE;
  const isElementLike = (value: unknown): value is Element =>
    typeof value === "object" &&
    value !== null &&
    "nodeType" in value &&
    value.nodeType === Node.ELEMENT_NODE;
  const isDocument = (node: Node): node is Document =>
    node.nodeType === Node.DOCUMENT_NODE;
  const isTree = (node: Node): node is Document | DocumentFragment =>
    isDocument(node) || node.nodeType === Node.DOCUMENT_FRAGMENT_NODE;
  const isShadowRoot = (node: Node): node is ShadowRoot =>
    node.nodeType === Node.DOCUMENT_FRAGMENT_NODE && "host" in node;
  // The element whose shadow root holds `node`. What another root calls its host fails as before, with a TypeError.
  const hostOf = (node: Node): Element | undefined => {
    const root = node.getRootNode();
    const host = "host" in root ? root.host : undefined;
    if (host === undefined || isElementLike(host)) {
      return host;
    }
    throw new TypeError(`Expected an element, not ${typeof host}.`);
  };
  // A document and a shadow root find an element by its id. An element that is in neither has no such root.
  // As an attribute: "#" would take the letters of an old page without a doctype in any case.
  const byId = (root: Node, id: string): Element | null | undefined =>
    isTree(root) ? root.querySelector(`[id="${CSS.escape(id)}"]`) : undefined;
  // The document or the shadow root that holds `node`. An element that is in neither fails as before, with a TypeError.
  const treeOf = (node: Node): Document | ShadowRoot => {
    const root = node.getRootNode();
    if (isDocument(root) || isShadowRoot(root)) {
      return root;
    }
    throw new TypeError("Expected a document or a shadow root.");
  };
  const hasLabels = (
    el: AnyElement
  ): el is AnyElement & { labels: NodeListOf<HTMLLabelElement> | null } =>
    el.labels !== undefined;

  const plain = (text: string): string =>
    text
      .replaceAll(/[\u200B\u00AD]/gu, "")
      .trim()
      .replaceAll(/\s+/gu, " ");
  const attribute = (el: Element, name: string): string =>
    el.getAttribute(name) ?? "";
  const isOneOf = <Tag extends string>(
    el: Element,
    ...tags: Tag[]
  ): el is ElementOf<Tag> => {
    const names: string[] = tags;
    return names.includes(el.localName);
  };
  const parentOf = (el: Element): Element | null =>
    el.assignedSlot ?? el.parentElement ?? hostOf(el) ?? null;

  // A focus or an aria- attribute says that an element is more than a decoration.
  const isMeant = (el: AnyElement): boolean =>
    (el.matches(FOCUSABLE) && !el.disabled) ||
    el.getAttributeNames().some((name) => name.startsWith("aria-"));
  const isPlainRole = (role: string): boolean =>
    role === "none" || role === "presentation";
  const tagRole = (el: Element): string => {
    if (isOneOf(el, "a", "area")) {
      return el.hasAttribute("href") ? "link" : "";
    }
    if (isOneOf(el, "input")) {
      if (el.type === "hidden") {
        return "";
      }
      return el.list && /^(?:text|search|email|tel|url)$/u.test(el.type)
        ? "combobox"
        : (INPUT_ROLES[el.type] ?? "textbox");
    }
    if (isOneOf(el, "select")) {
      return el.multiple || el.size > 1 ? "listbox" : "combobox";
    }
    if (isOneOf(el, "img")) {
      return el.getAttribute("alt") === "" && !el.title && !isMeant(el)
        ? "presentation"
        : "img";
    }
    if (!isOneOf(el, "td")) {
      return TAG_ROLES[el.localName] ?? "";
    }
    const table = el.closest("table");
    const tableRole = table === null ? "" : roleOf(table);
    if (isPlainRole(tableRole)) {
      return tableRole;
    }
    return tableRole.endsWith("grid") ? "gridcell" : "cell";
  };
  const roleOf = (el: Element): string => {
    const given = words(attribute(el, "role").toLowerCase()).find((role) =>
      VALID_ROLES.includes(role)
    );
    return given === undefined || (isPlainRole(given) && isMeant(el))
      ? tagRole(el)
      : given;
  };

  const isDrawn = (el: Element): boolean =>
    el.checkVisibility() && getComputedStyle(el).visibility === "visible";
  const isCode = (el: Element): boolean =>
    el.matches("style, script, noscript, template");
  // Hidden from a screen reader.
  const isHidden = (el: Element): boolean => {
    if (isCode(el)) {
      return true;
    }
    if (!isOneOf(el, "slot")) {
      if (getComputedStyle(el).display === "contents") {
        return ![...el.childNodes].some((child) =>
          isText(child)
            ? child.data.trim() !== ""
            : isElement(child) && !isHidden(child)
        );
      }
      if (!isDrawn(isOneOf(el, "option") ? (el.closest("select") ?? el) : el)) {
        return true;
      }
    }
    for (let node: Element | null = el; node !== null; node = parentOf(node)) {
      if (
        attribute(node, "aria-hidden").toLowerCase() === "true" ||
        (node.parentElement?.shadowRoot && !node.assignedSlot)
      ) {
        return true;
      }
    }
    return false;
  };

  // ---------- the accessible name ----------

  const labelledBy = (el: Element): Element[] =>
    attribute(el, "aria-labelledby")
      .split(/\s+/u)
      .filter(Boolean)
      .flatMap((id) => byId(el.getRootNode(), id) ?? []);

  // The text a style sheet puts before or after the content: an icon of a font, a star.
  const drawnText = (el: Element, pseudo: string): string => {
    const { content, display, visibility } = getComputedStyle(el, pseudo);
    if (
      content === "none" ||
      content === "normal" ||
      display === "none" ||
      visibility === "hidden"
    ) {
      return "";
    }
    const TEXT = /"(?<quoted>(?:[^"\\]|\\.)*)"|attr\((?<name>[\w-]+)\)/gu;
    const spoken = content.replace(/^.*\/\s*(?=["a])/u, "");
    if (spoken.replaceAll(TEXT, "").trim() !== "") {
      return "";
    }
    const text = [...spoken.matchAll(TEXT)]
      .map(([, quoted, name]) =>
        name === undefined
          ? there(quoted, "a quoted text").replaceAll(
              /\\(?<character>.)/gu,
              "$1"
            )
          : attribute(el, name)
      )
      .join("");
    return display === "inline" ? text : ` ${text} `;
  };

  interface How {
    part: "" | "content" | "label";
    isReferred?: boolean;
    isHiddenOk?: boolean;
    seen: Set<Element>;
  }
  // `how`: { part, isReferred, isHiddenOk, seen }. `part` is '' for the element that is named, 'content' inside it, and
  // 'label' in a label or in what aria-labelledby points to, where any text counts.
  const contentName = (el: AnyElement, how: How): string => {
    if (el.isContentEditable) {
      return TYPED;
    }
    const isShown = (text: Text): boolean =>
      how.isHiddenOk ||
      !(
        (el.shadowRoot && !text.assignedSlot) ||
        (isOneOf(el, "details") && !el.open)
      );
    const nameOfNode = (node: Node): string => {
      if (isText(node)) {
        return isShown(node) ? node.data : "";
      }
      if (!isElement(node)) {
        return "";
      }
      const name = nameOf(node, how);
      return getComputedStyle(node).display === "inline" && !isOneOf(node, "br")
        ? name
        : ` ${name} `;
    };
    const slotted = isOneOf(el, "slot") ? el.assignedNodes() : [];
    const nodes =
      slotted.length > 0
        ? slotted
        : [...el.childNodes, ...(el.shadowRoot?.childNodes ?? [])].filter(
            (node) => !("assignedSlot" in node && node.assignedSlot)
          );
    return [
      drawnText(el, "::before"),
      ...nodes.map(nameOfNode),
      drawnText(el, "::after"),
    ].join("");
  };

  const nameFromLabels = (
    el:
      | HTMLInputElement
      | HTMLButtonElement
      | HTMLSelectElement
      | HTMLTextAreaElement,
    seen: Set<Element>
  ): string | null => {
    // what is in the field itself is no part of its name
    seen.add(el);
    const labels = [...(el.labels ?? [])];
    return labels.length === 0
      ? null
      : labels
          .map((label) =>
            nameOf(label, { part: "label", isHiddenOk: isHidden(label), seen })
          )
          .filter(Boolean)
          .join(" ");
  };

  // The name HTML gives an element, or null when that is its content.
  const htmlName = (el: AnyElement, seen: Set<Element>): unknown => {
    const { title } = el;
    if (isOneOf(el, "input") && /^(?:button|submit|reset)$/u.test(el.type)) {
      return el.value.trim() ? el.value : (BUTTON_NAMES[el.type] ?? title);
    }
    if (isOneOf(el, "input", "button", "select", "textarea")) {
      const fromLabels = nameFromLabels(el, seen);
      if (fromLabels !== null || isOneOf(el, "button")) {
        return fromLabels;
      }
      if (el.type === "file") {
        return "Choose File";
      }
      if (isOneOf(el, "input") && el.type === "image") {
        return el.alt || title || "Submit";
      }
      return (
        title ||
        (/^(?:text|password|number|search|tel|email|url|textarea)$/u.test(
          el.type
        )
          ? attribute(el, "placeholder")
          : "")
      );
    }
    if (isOneOf(el, "img", "area")) {
      return el.alt || title;
    }
    if (isOneOf(el, "option", "optgroup")) {
      return attribute(el, "label") || null;
    }
    const drawing =
      isOneOf(el, "svg") || el.ownerSVGElement
        ? [...el.children].find((child) => isOneOf(child, "title"))
        : undefined;
    return drawing?.textContent ?? null;
  };

  const nameOf = (el: Element, how: How): string => {
    const { part, isReferred, isHiddenOk, seen } = how;
    if (seen.has(el) || isCode(el) || (!isHiddenOk && isHidden(el))) {
      return "";
    }
    const named = isReferred ? [] : labelledBy(el);
    const referred = named
      .map((other) =>
        nameOf(other, {
          part: "label",
          isReferred: true,
          isHiddenOk: isHidden(other),
          seen,
        })
      )
      .join(" ");
    if (referred !== "") {
      return referred;
    }
    const role = roleOf(el);
    const isPlain = isPlainRole(role);
    if (part !== "" && role === "menu") {
      return "";
    }
    if (part !== "" && FIELD_ROLES.includes(role)) {
      return TYPED;
    }
    const label = attribute(el, "aria-label");
    const given = label.trim() === "" && !isPlain ? htmlName(el, seen) : label;
    seen.add(el);
    if (given !== null && !(isPlain && label.trim() === "")) {
      return asText(given);
    }
    const isByContent =
      NAMED_BY_CONTENT.includes(role) ||
      isOneOf(el, "summary") ||
      part === "label" ||
      (part === "content" && !NOT_IN_A_NAME.includes(role));
    const content = isByContent
      ? contentName(el, { ...how, part: part || "content" })
      : "";
    return (
      (part === "" ? content.trim() : content) ||
      (isPlain ? "" : attribute(el, "title"))
    );
  };
  const accessibleName = (el: Element): string =>
    plain(nameOf(el, { part: "", seen: new Set() }));

  return {
    TYPED,
    FOUND_BY_ROLE,
    FOCUSABLE,
    toText,
    asText,
    there,
    isText,
    isElement,
    hostOf,
    treeOf,
    hasLabels,
    plain,
    attribute,
    isOneOf,
    parentOf,
    roleOf,
    labelledBy,
    accessibleName,
  };
};

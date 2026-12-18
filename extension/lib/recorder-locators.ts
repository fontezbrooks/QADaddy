// How Playwright finds an element of a page again: by itself, and by the row it stands in. `locatorRules` is sent to the page as text, so
// it uses nothing from outside itself.

import type { AnyElement, elementRules } from "./recorder-elements.ts";
import type { Locator, Row, RowPart } from "./types.ts";

/** `hasTestIds` false answers as if the page had no test ids. `hasWays` asks lookUp() for the ways too. */
export interface LookUpOptions {
  hasTestIds?: boolean;
  hasWays?: boolean;
}
/** A locator with what tells whether another element is found by it too. */
type Candidate = Locator & {
  isFound: (other: Element, name: string) => boolean;
};
interface Shown {
  isShown?: true;
}
export interface LocatorRules {
  locatorOf: (used: Element, options?: LookUpOptions) => Locator;
  describe: (used: Element) => { locator: Locator; ways: Row[] };
}

/**
 * Makes `{ locatorOf, describe }`. `locatorOf(element)` says how Playwright finds the element again: { by, name, role, nth, of }. `by` is the first
 * of testid, role, label, placeholder, text and css that finds this one element and no other. `nth` (from 0) is there only
 * when none does, and `of` is how many there were. `isShown` says that a hidden copy looks like it too, which does not count. `describe(element)` adds its `ways`, see waysOf(). Sent to the page as text too. With `hasTestIds` false it answers as if the page had no test ids.
 * `rules` is what `elementRules` makes.
 */
export const locatorRules = (
  rules: ReturnType<typeof elementRules>
): LocatorRules => {
  const {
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
  } = rules;
  const MAX_NAME = 100;
  // another run has another one
  const RECORD_ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/iu;
  // not "radix-12" or "a8f3": those change with each build or load
  const PLAIN_ID = /^[a-z]+(?:[_-][a-z]+)*$/iu;

  // ---------- which element ----------

  // All elements, also those in open shadow roots.
  const everything = (root: Document | ShadowRoot = document): Element[] => {
    const found = [...root.querySelectorAll("*")];
    return [
      ...found,
      ...found.flatMap((el) =>
        el.shadowRoot ? everything(el.shadowRoot) : []
      ),
    ];
  };
  // Some pages keep a copy of a list that nobody can use, from another tab or the page before. CSS takes it for visible.
  const isCopy = (el: Element): boolean =>
    el.closest('[aria-hidden="true"], [inert]') !== null ||
    (hostOf(el) !== undefined && isCopy(there(hostOf(el), "the host")));

  // A checkbox that is drawn with CSS is often hidden, or lies under the drawing. Playwright clicks only what it can hit.
  const isCheckable = (el: Element): el is HTMLInputElement =>
    el.matches('input[type="checkbox"], input[type="radio"]');
  const reachable = (el: Element): Element => {
    const [label] = isCheckable(el)
      ? there(el.labels, "the labels of a field")
      : [];
    if (label === undefined) {
      return el;
    }
    const { left, top, width, height } = el.getBoundingClientRect();
    // null outside the window
    const hit = treeOf(el).elementFromPoint(left + width / 2, top + height / 2);
    return width > 0 && height > 0 && (hit === null || hit === el) ? el : label;
  };

  // Selectors that do not depend on the place of the element, as { name, isFound }, the ones on the element itself first.
  // An address with a query is not used: it can hold a token.
  const selectorsOf = (
    el: AnyElement
  ): { name: string; isFound: (other: Element) => boolean }[] => {
    const tag = CSS.escape(el.localName);
    const having = (names: string[], start = ""): string[] =>
      names
        .filter((name) => attribute(el, name) !== "")
        .map(
          (name) => `${start}[${name}=${JSON.stringify(attribute(el, name))}]`
        );
    const value = /^(?:radio|checkbox)$/u.test(toText(el.type))
      ? having(["value"]).join("")
      : "";
    const own = [
      ...having(["data-test", "data-test-id", "data-qa", "data-cy"]),
      ...(PLAIN_ID.test(el.id) ? [`#${el.id}`] : []),
      ...having(["name"], tag).map((selector) => selector + value),
      ...having(["href"], tag).filter((selector) => !selector.includes("?")),
    ];
    const around = el.parentElement?.closest("[id]");
    const aroundId = around && PLAIN_ID.test(around.id) ? around.id : null;
    // For Playwright the inside of a shadow root is inside the element that has it.
    const isAround = (other: Element | null): boolean =>
      other !== null && (other.id === aroundId || isAround(parentOf(other)));
    return [
      ...own.map((selector) => ({
        name: selector,
        isFound: (other: Element) => other.matches(selector),
      })),
      ...(aroundId === null ? [] : [...own, tag]).map((selector) => ({
        name: `#${aroundId} ${selector}`,
        isFound: (other: Element) =>
          other.matches(selector) && isAround(parentOf(other)),
      })),
    ];
  };

  // The shortest way down to the element by tags and places.
  const pathTo = (
    el: Element,
    isOnlyOne: (path: string) => boolean
  ): string => {
    let path = "";
    for (
      let node: Element | null = el;
      node !== null;
      node = node.parentElement
    ) {
      const { localName } = node;
      const alike = [...(node.parentNode?.children ?? [])].filter(
        (other) => other.localName === localName
      );
      const step = PLAIN_ID.test(node.id)
        ? `#${node.id}`
        : `${CSS.escape(localName)}${alike.length > 1 ? `:nth-of-type(${alike.indexOf(node) + 1})` : ""}`;
      path = path === "" ? step : `${step} > ${path}`;
      if (isOnlyOne(path)) {
        break;
      }
    }
    return path;
  };

  // ---------- the row of an element ----------

  const ROW =
    'li, tr, article, [role="listitem"], [role="row"], [role="treeitem"]';
  const ROW_ROLE = /^(?:listitem|row|treeitem)$/u;
  // of one row
  const MAX_IDS = 8;
  // rows in rows
  const MAX_ROWS = 3;
  const kindOf = (row: Element): string =>
    ROW_ROLE.test(attribute(row, "role"))
      ? `[role="${attribute(row, "role")}"]`
      : row.localName;
  // The words in a text that can be the id of a record, also inside "room-<id>-delete". Which of them are, the answers tell.
  const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/giu;
  const idsIn = (text: string): string[] => [
    ...(text.match(UUID) ?? []),
    ...[
      ...text.replaceAll(UUID, " ").split(/[^\w.~:+=-]+/u),
      ...text.replaceAll(UUID, " ").split(/[^A-Za-z0-9]+/u),
    ].filter(
      (word) =>
        /^\d{6,}$/u.test(word) ||
        (word.length >= 12 && /\d/u.test(word) && /[a-z]/iu.test(word))
    ),
  ];
  // The attributes that can hold an id. Not `value`: that can be typed.
  const idAttributes = (node: Element): [string, string][] =>
    node
      .getAttributeNames()
      .filter((name) => /^(?:id|href|data-[\w-]+)$/u.test(name))
      .map((name) => [name, attribute(node, name)]);

  const search = (
    used: Element,
    { hasTestIds = true }: LookUpOptions = {}
  ): { locatorOf: () => Locator; waysOf: () => Row[] } => {
    const elements = everything();
    const el: AnyElement = reachable(used);
    const texts = new Map<Node, string>();
    // All text in an element, hidden or not, as getByText and getByLabel read it.
    const rawText = (node: Node): string => {
      if (isText(node)) {
        return node.data;
      }
      const known = texts.get(node);
      if (known !== undefined) {
        return known;
      }
      const read = (): string => {
        const element: AnyElement | undefined = isElement(node)
          ? node
          : undefined;
        if (element?.matches("script, noscript, style, head, head *")) {
          return "";
        }
        // React keeps what is typed into a text area in its content too.
        if (
          element?.isContentEditable ||
          (element?.matches("textarea") && element.value !== "")
        ) {
          return TYPED;
        }
        if (element?.matches("input")) {
          return /^(?:submit|button|reset)$/u.test(toText(element.type))
            ? asText(element.value)
            : "";
        }
        return [
          ...node.childNodes,
          ...(element?.shadowRoot ? [element.shadowRoot] : []),
        ]
          .filter(({ nodeType }) => nodeType !== Node.COMMENT_NODE)
          .map(rawText)
          .join("");
      };
      const text = read();
      texts.set(node, text);
      return text;
    };
    const textOf = (node: Node): string => plain(rawText(node));
    const isInnermost = (node: Element, text: string): boolean =>
      ![...node.children, ...(node.shadowRoot ? [node.shadowRoot] : [])].some(
        (child) => textOf(child) === text
      );
    const labelsOf = (node: AnyElement): string[] => {
      const named = labelledBy(node);
      if (named.length > 0) {
        return named.map(textOf);
      }
      return attribute(node, "aria-label").trim()
        ? [plain(attribute(node, "aria-label"))]
        : (hasLabels(node) ? [...(node.labels ?? [])] : []).map(textOf);
    };

    /**
     * The elements that look alike, as { found, shown }. Hidden copies do not count, and `shown` is then { isShown: true }. When
     * the one that is looked for stands in a hidden part itself, all of them count: some pages mark a part wrongly.
     */
    const lookAlikes = (
      isAlike: (other: Element) => boolean,
      isWanted: (other: Element) => boolean
    ): { found: Element[]; shown: Shown } => {
      const all = elements.filter(isAlike);
      const usable = all.filter((other) => !isCopy(other));
      return usable.length < all.length && usable.some(isWanted)
        ? { found: usable, shown: { isShown: true } }
        : { found: all, shown: {} };
    };

    // HTML gives a password field no role
    const role = el.type === "password" ? "" : roleOf(el);
    const all: Candidate[] = [
      {
        by: "testid",
        name: attribute(el, "data-testid"),
        isFound: (other, name) => attribute(other, "data-testid") === name,
      },
      {
        by: "role",
        role,
        name: FOUND_BY_ROLE.includes(role) ? accessibleName(el) : "",
        isFound: (other, name) =>
          roleOf(other) === role && accessibleName(other) === name,
      },
      {
        by: "label",
        name: labelsOf(el)[0] ?? "",
        isFound: (other, name) => labelsOf(other).includes(name),
      },
      {
        by: "placeholder",
        name: attribute(el, "placeholder"),
        isFound: (other, name) => attribute(other, "placeholder") === name,
      },
      {
        by: "text",
        name: textOf(el),
        isFound: (other, name) =>
          textOf(other) === name && isInnermost(other, name),
      },
      ...selectorsOf(el).map((selector) => ({
        by: "css" as const,
        ...selector,
      })),
    ];
    const candidates = all
      .filter(
        ({ by, name }) =>
          hasTestIds || (by !== "testid" && !/\[data-/u.test(name))
      )
      .filter(
        ({ name }) =>
          name !== "" &&
          name.length <= MAX_NAME &&
          !name.includes(TYPED) &&
          !RECORD_ID.test(name)
      );

    const locatorOf = (): Locator => {
      let numbered: Locator | null = null;
      for (const { isFound, ...locator } of candidates) {
        // getByText finds the innermost element with the words. A click on that is a click on the one around it.
        const isWanted = (other: Element): boolean =>
          other === el || (locator.by === "text" && el.contains(other));
        const { found, shown } = lookAlikes(
          (other) => isFound(other, locator.name),
          isWanted
        );
        const at = found.findIndex(isWanted);
        if (at !== -1 && found.length === 1) {
          return { ...locator, ...shown };
        }
        if (at !== -1) {
          numbered ??= { ...locator, nth: at, of: found.length, ...shown };
        }
      }
      if (numbered !== null) {
        return numbered;
      }
      const matching = (selector: string): { found: Element[]; shown: Shown } =>
        lookAlikes(
          (other) => other.matches(selector),
          (other) => other === el
        );
      const name = pathTo(
        el,
        (selector) => matching(selector).found.length === 1
      );
      const { found, shown } = matching(name);
      return {
        by: "css",
        name,
        ...(found.length === 1
          ? {}
          : { nth: found.indexOf(el), of: found.length }),
        ...shown,
      };
    };

    const holds = (
      node: Element,
      { kind, in: place, isOwn, id }: RowPart
    ): boolean =>
      node.matches(kind) &&
      (place === "text"
        ? rawText(node).includes(id)
        : (isOwn ? [node] : [...node.querySelectorAll(`[${place}]`)]).some(
            (one) => attribute(one, place).includes(id)
          ));
    const idsOf = (row: Element): RowPart[] => {
      const kind = kindOf(row);
      const isRow = row.matches(ROW);
      // not in a row in this row
      const own = isRow
        ? [...row.querySelectorAll("*")].filter(
            (node) => node.parentElement?.closest(ROW) === row
          )
        : [];
      const textNodes = (isRow ? [row, ...own] : [])
        .filter((node: AnyElement) => !node.isContentEditable)
        .flatMap((node) => [...node.childNodes])
        .filter(isText);
      const found: RowPart[] = [
        ...idAttributes(row).flatMap(([name, value]) =>
          idsIn(value).map((id) => ({
            kind,
            in: name,
            isOwn: true as const,
            id,
          }))
        ),
        ...textNodes.flatMap((node) =>
          idsIn(node.data).map((id) => ({ kind, in: "text", id }))
        ),
        ...own.flatMap((node) =>
          idAttributes(node).flatMap(([name, value]) =>
            idsIn(value).map((id) => ({ kind, in: name, id }))
          )
        ),
      ];
      return found
        .filter((one, at) => found.findIndex(({ id }) => id === one.id) === at)
        .slice(0, MAX_IDS);
    };

    /**
     * The ways to find the element by the id of its record: [{ rows: [{ kind, in, isOwn, id, isShown }], locator }], the best first.
     * `kind` is the tag or the role of the row, `in` is 'text' or the attribute that holds the id, and `isOwn` says that it is
     * the row's own one. Each way finds this one element. Without `locator` the row itself is the element.
     */
    const waysOf = (): Row[] => {
      const isUsed =
        el.matches(FOCUSABLE) ||
        FOUND_BY_ROLE.includes(role) ||
        isOneOf(el, "summary", "label");
      // the words in a cell are the record's
      const target =
        isUsed && role !== "cell" && role !== "gridcell"
          ? el
          : (el.closest('td, [role="cell"], [role="gridcell"]') ?? el);
      const isNamed =
        isUsed && target === el && role !== "cell" && role !== "gridcell";
      const levels: { node: Element; ids: RowPart[] }[] = [];
      for (
        let node: Element | null = target;
        node !== null && levels.length < MAX_ROWS;
        node = node.parentElement
      ) {
        const ids =
          node.matches(ROW) ||
          idAttributes(node).some(([, value]) => idsIn(value).length > 0)
            ? idsOf(node)
            : [];
        if (ids.length > 0) {
          levels.push({ node, ids });
        }
      }
      const wayOf = (
        row: Element,
        rows: [RowPart] | [RowPart, RowPart]
      ): Row[] => {
        const outer =
          rows.length === 1
            ? null
            : elements.filter((node) => holds(node, rows[0]));
        const inner = there(rows.at(-1), "a row");
        const { found: last, shown } = lookAlikes(
          (node) =>
            holds(node, inner) &&
            (outer === null ||
              outer.some((other) => other !== node && other.contains(node))),
          (node) => node === row
        );
        if (!last.includes(row)) {
          return [];
        }
        // what is in a hidden row is hidden too
        const marked = [...rows.slice(0, -1), { ...inner, ...shown }];
        if (row === target) {
          return last.length === 1 ? [{ rows: marked }] : [];
        }
        const steps: string[] = [];
        for (
          let node: Element = target;
          node !== row;
          node = there(node.parentElement, "the row around the element")
        ) {
          const { localName } = node;
          steps.unshift(
            `${CSS.escape(localName)}:nth-of-type(${[...there(node.parentNode, "the parent of the element").children].filter((other) => other.localName === localName).indexOf(node) + 1})`
          );
        }
        const path = steps.join(" > ");
        const byPath: Candidate = {
          by: "css",
          name: path,
          isFound: (other) => other.matches(path),
        };
        for (const { isFound, ...locator } of [
          ...(isNamed ? candidates : []),
          byPath,
        ]) {
          const isWanted = (other: Element): boolean =>
            other === target ||
            (locator.by === "text" && target.contains(other));
          const { found, shown: own } = lookAlikes(
            (other) =>
              isFound(other, locator.name) &&
              last.some((one) => one !== other && one.contains(other)),
            isWanted
          );
          if (found.length === 1 && isWanted(there(found[0], "the element"))) {
            return [{ rows: marked, locator: { ...locator, ...own } }];
          }
        }
        return [];
      };
      const single = levels.flatMap(({ node, ids }) =>
        ids.flatMap((id) => wayOf(node, [id]).map((way) => ({ id, way })))
      );
      const isAlone = (id: RowPart): boolean =>
        single.some((one) => one.id === id);
      const pairs = levels.flatMap(({ node, ids }, at) =>
        levels
          .slice(at + 1)
          .flatMap((outer) =>
            ids
              .filter((id) => !isAlone(id))
              .flatMap((id) =>
                outer.ids.flatMap((other) => wayOf(node, [other, id]))
              )
          )
      );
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
};

// Goes through every element of a page that can be used, and checks that its locator, or the way to its row, finds that one again.

import type { Locator, Page } from "playwright-core";

import type { Row, Locator as Written } from "../../extension/lib/types.ts";
import { there } from "../../extension/test/helpers.ts";
import { isLocator, finderOf, isUsed, checkFound } from "./clicks-page.ts";
import type { RecorderInPage, Result } from "./clicks-page.ts";

/** Runs in the page: the element of the item at `index`. */
const elementAt = (items: { element?: Element }[], index: number): Element => {
  const element = items[index]?.element;
  if (element === undefined) {
    throw new TypeError(`No element at ${index}`);
  }
  return element;
};

const USABLE = [
  "a[href]",
  "button",
  "input:not([type=hidden])",
  "select",
  "textarea",
  "summary",
  ...[
    "button",
    "link",
    "checkbox",
    "radio",
    "switch",
    "tab",
    "menuitem",
    "option",
    "combobox",
    "treeitem",
  ].map((role) => `[role=${role}]`),
].join(", ");

/**
 * Checks the locators of all visible elements of a page that can be used, as usual and as if there were no test ids. It only
 * reads the page. Returns a list of { hasTestIds, locator, tag, role, result }, see checkFound().
 */
export const surveyLocators = async (
  page: Page
): Promise<
  {
    hasTestIds: boolean;
    locator: Written | undefined;
    tag: string;
    role: string;
    result: Result;
  }[]
> => {
  const looked = await page.evaluateHandle((usable) => {
    const { lookUp }: RecorderInPage = Reflect.get(
      window,
      Symbol.for("QADaddy recorder")
    );
    const within = (root: ParentNode): Element[] =>
      [...root.querySelectorAll("*")].flatMap((el) => [
        el,
        ...(el.shadowRoot ? within(el.shadowRoot) : []),
      ]);
    // Runs in the page, so it has to be in here.
    const isShown = (el: Element) =>
      el.checkVisibility({ visibilityProperty: true }) &&
      el.getBoundingClientRect().width > 0 &&
      el.getBoundingClientRect().height > 0;
    return within(document)
      .filter((el) => el.matches(usable) && isShown(el))
      .flatMap((el) =>
        [true, false].map((hasTestIds) => ({
          hasTestIds,
          ...lookUp(el, { hasTestIds }),
        }))
      );
  }, USABLE);
  const list = await looked.evaluate((items) =>
    items.map(({ hasTestIds, locator, element }) => ({
      hasTestIds,
      locator,
      tag: element.localName,
      role: element.getAttribute("role") ?? "",
    }))
  );
  const checked = [];
  for (const [at, item] of list.entries()) {
    const element = await looked.evaluateHandle(elementAt, at);
    const result = await checkFound(page, item.locator, element).catch(
      (): Result => "wrong"
    );
    // the page can have drawn it anew meanwhile
    const isThere = await element.evaluate((el) => el.isConnected);
    if (result === "right" || isThere) {
      checked.push({ ...item, result });
    }
    await element.dispose();
  }
  return checked;
};

/** The row of one of the recorder's ways as a Playwright locator, as the browser test writes it. */
const rowLocator = (page: Page, { rows, locator }: Row): Locator => {
  let around: Page | Locator = page;
  for (const { kind, in: place, isOwn, id, isShown: isSeen } of rows) {
    const found: Locator = isOwn
      ? around.locator(`${kind}[${place}*="${id}"]`)
      : around
          .locator(kind)
          .filter(
            place === "text"
              ? { hasText: id }
              : { has: page.locator(`[${place}*="${id}"]`) }
          );
    around = isSeen
      ? found.and(
          page.locator(
            ':not([aria-hidden="true"], [aria-hidden="true"] *, [inert], [inert] *)'
          )
        )
      : found;
  }
  return locator === undefined
    ? there(isLocator(around) ? around : null, "a row")
    : finderOf(around, locator);
};

interface SurveyedRow {
  kind: string;
  places: string[];
  isKnown: boolean;
  hasCopy: boolean;
  result: Exclude<Result, "missing"> | "no way" | "nothing to use";
}

/**
 * The visible rows of a page. `known` are the values of the answers so far. Returns a list of { kind, places, isKnown, hasCopy, result }:
 * where ids stand ('text', 'link', 'attribute'), whether one of them is known, whether a hidden part of the page has a row with
 * such an id too, and what the way through that id finds for the first thing in the row that can be used: 'right', 'none',
 * 'several', 'wrong', 'no way', or 'nothing to use'. Only reads.
 */
export const surveyRows = async (
  page: Page,
  known: Set<string>,
  limit = 80
): Promise<SurveyedRow[]> => {
  const looked = await page.evaluateHandle(
    ([usable, most]) => {
      const { lookUp }: RecorderInPage = Reflect.get(
        window,
        Symbol.for("QADaddy recorder")
      );
      // Runs in the page, so it has to be in here.
      const idsIn = (text: string) =>
        [
          ...(text.match(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/giu) ??
            []),
          ...text.split(/[^\w.~:+=-]+/u),
          ...text.split(/[^A-Za-z0-9]+/u),
        ].filter(
          (word) =>
            /^\d{6,}$/u.test(word) ||
            (word.length >= 12 && /\d/u.test(word) && /[a-z]/iu.test(word))
        );
      const { copy = [], real = [] } = Object.groupBy(
        document.querySelectorAll(
          "li, tr, article, [role=listitem], [role=row], [role=treeitem]"
        ),
        (row) =>
          row.closest('[aria-hidden="true"], [inert]') ? "copy" : "real"
      );
      const copies = copy.map((row) => row.outerHTML).join(",");
      return real
        .filter(
          (row) =>
            row.checkVisibility() && row.getBoundingClientRect().height > 0
        )
        .slice(0, most)
        .map((row) => {
          const all = [row, ...row.querySelectorAll("*")];
          const attributes = (test: (name: string) => boolean) =>
            all.flatMap((node) =>
              node
                .getAttributeNames()
                .filter(test)
                .flatMap((name) => idsIn(node.getAttribute(name) ?? ""))
            );
          const used = all.find(
            (node) =>
              node !== row &&
              node.matches(usable) &&
              node.checkVisibility() &&
              node.getBoundingClientRect().width > 0 &&
              node.closest(
                "li, tr, article, [role=listitem], [role=row], [role=treeitem]"
              ) === row
          );
          const ids = {
            text: idsIn(row.textContent),
            link: attributes((name) => name === "href"),
            attribute: attributes((name) => /^(?:id|data-.*)$/u.test(name)),
          };
          return {
            kind: row.getAttribute("role") ?? row.localName,
            ids,
            copied: Object.values(ids)
              .flat()
              .filter((id) => copies.includes(id)),
            ...(used ? lookUp(used, { hasWays: true }) : {}),
          };
        });
    },
    [USABLE, limit] as const
  );
  const list = await looked.evaluate((items) =>
    items.map(({ kind, ids, copied, ways }) => ({ kind, ids, copied, ways }))
  );
  const checked = [];
  for (const [at, { kind, ids, copied, ways }] of list.entries()) {
    const way = ways?.find(({ rows }) => rows.every(({ id }) => known.has(id)));
    let result: SurveyedRow["result"] =
      ways === undefined ? "nothing to use" : "no way";
    if (way !== undefined) {
      const element = await looked.evaluateHandle(elementAt, at);
      const written = rowLocator(page, way);
      const count = await written.count();
      const isRight = count === 1 && (await written.evaluate(isUsed, element));
      const oneOnly = isRight ? "right" : "wrong";
      const others = count === 0 ? "none" : "several";
      result = count === 1 ? oneOnly : others;
      // drawn anew meanwhile
      if (
        result !== "right" &&
        !(await element.evaluate((el) => el.isConnected))
      ) {
        continue;
      }
    }
    checked.push({
      kind,
      places: Object.entries(ids)
        .filter(([, found]) => found.length > 0)
        .map(([place]) => place),
      isKnown: Object.values(ids)
        .flat()
        .some((id) => known.has(id)),
      hasCopy: copied.some((id) => known.has(id)),
      result,
    });
  }
  return checked;
};

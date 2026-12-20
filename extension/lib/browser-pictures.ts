// Pure: the pictures that a browser test compares, when it is asked to: where one is taken, what it is called, and the helper that takes it.
// Playwright compares them. The helper covers what is new in each run, so that two good runs look the same.

import { actionNote } from "./actions.ts";
import { isFrame, isOpen, itemAt } from "./browser-calls.ts";
import { expected, isIdLike, safeDecode } from "./correlate.ts";
import type { Action } from "./types.ts";

/** How many seconds a picture may take: the page comes to rest, and then Playwright compares. */
export const PICTURE_S = 15;
const MAX_NAME = 40;

/** A picture and its place: before the action at `before`, or after the last one when that is their number. */
export interface Picture {
  before: number;
  name: string;
}

/** The path of a page as words for a file name. An id is the word "id": a new recording has another one. */
const wordsOf = (page: string): string => {
  const { pathname, hash } = new URL(page);
  const route = /^#!?(?<path>\/[^?]*)/u.exec(hash)?.[1] ?? "";
  const words = `${pathname}${route}`
    .split("/")
    .map(safeDecode)
    .map((part) =>
      isIdLike(part)
        ? "id"
        : part.normalize("NFC").replaceAll(/[^\p{L}\p{N}]+/gu, "-")
    )
    .join("-")
    .replaceAll(/-{2,}/gu, "-");
  const cut = [...words.replace(/^-/u, "")].slice(0, MAX_NAME).join("");
  return cut.replace(/-$/u, "") || "home";
};

/**
 * The pictures of a test: one at the end of each page and one at the end of all. `leads` are the actions after which the page is another
 * one. A page that moved on by itself has none, because nobody knows when that happens.
 */
export const picturesOf = (
  actions: Action[],
  leads: Set<number>
): Picture[] => {
  const endOfPage = (at: number): number[] => {
    const next = actions.findIndex(
      (action, index) => index > at && !isFrame(action)
    );
    // The test opens the next page itself, so the last action of this one is over.
    const isOpened =
      isOpen(itemAt(actions, next)) &&
      (isOpen(itemAt(actions, at)) || actionNote(actions, next) === "");
    if (isOpened) {
      return [next];
    }
    return isOpen(itemAt(actions, at)) ? [] : [at];
  };
  const ends = [...leads].flatMap((at) =>
    endOfPage(at).map((before) => ({
      before,
      words: wordsOf(itemAt(actions, at).page),
    }))
  );
  const last = expected(
    actions.findLast((action) => !isFrame(action)),
    "an action"
  );
  return [
    ...ends,
    { before: actions.length, words: `${wordsOf(last.page)}-end` },
  ].map(({ before, words }, index) => ({
    before,
    name: `${String(index + 1).padStart(2, "0")}-${words}.png`,
  }));
};

/** The line that takes the picture in front of the action at `index`, when there is one. */
export const pictureLines = (pictures: Picture[], index: number): string[] =>
  pictures
    .filter(({ before }) => before === index)
    .flatMap(({ name }) => [
      "",
      `  await look(pictures, ${JSON.stringify(name)});`,
    ]);

export const PICTURES_NOTE =
  "It compares pictures of the pages with those of the first run. Look at each picture before you commit it: personal data can be in it.";

// Covered text is replaced and not painted over: "Room 7f3a" is not as wide as "Room 1111", so a box over it would differ too, and all
// that stands behind it would move. A field keeps its size, so there the box of Playwright will do.
export const PICTURES = [
  "// What the pictures need: the values that this run was given, and what the page is loading.",
  "type Pictures = { page: Page; given: string[]; loading: Set<Request>; changedAt: number };",
  "",
  "function watchPictures(page: Page, given: string[]): Pictures {",
  "  const pictures: Pictures = { page, given, loading: new Set(), changedAt: Date.now() };",
  "  const onEnd = (request: Request) => { if (pictures.loading.delete(request)) pictures.changedAt = Date.now(); };",
  "  page.on('request', (request) => { pictures.loading.add(request); pictures.changedAt = Date.now(); });",
  "  page.on('requestfinished', onEnd).on('requestfailed', onEnd);",
  "  return pictures;",
  "}",
  "",
  "// Compares the page with its picture. First it waits until the page has loaded nothing for half a second, but 5 seconds at most.",
  "// A difference does not stop the test, so that one run shows them all.",
  "async function look(pictures: Pictures, name: string): Promise<void> {",
  "  const { page, given, loading } = pictures;",
  "  const begun = Date.now();",
  "  const isLoading = () => loading.size > 0 || Date.now() - Math.max(begun, pictures.changedAt) < 500;",
  "  while (isLoading() && Date.now() < begun + 5_000) await new Promise((done) => setTimeout(done, 50));",
  "  const uncover = await Promise.all(page.frames().map((frame) => cover(frame, given)));",
  "  try {",
  `    const mask = page.frames().map((frame) => frame.locator('input[type="password"], [data-qadaddy-covered]'));`,
  "    await expect.soft(page).toHaveScreenshot(name, { fullPage: true, mask });",
  "  } finally {",
  "    await Promise.all(uncover.map((undo) => undo()));",
  "  }",
  "}",
  "",
  "// Covers what is new in each run: the values that this run was given, and all that looks like an id or like a time of a computer.",
  "// Each sign becomes an x until the picture is taken. A field is marked, and Playwright lays a box over it.",
  "async function cover(frame: Frame, given: string[]): Promise<() => Promise<void>> {",
  "  const covering = frame.evaluateHandle((values: string[]) => {",
  `    const plain = (text: string) => text.replace(/[.*+?^\${}()|[\\]\\\\/]/g, '\\\\$&');`,
  "    // A short value can be a part of any word.",
  `    const patterns = values.map((value) => value.trim()).filter(Boolean).sort((a, b) => b.length - a.length).map((value) => (value.length < 4 ? \`(?<![\\\\p{L}\\\\p{N}])\${plain(value)}(?![\\\\p{L}\\\\p{N}])\` : plain(value)));`,
  "    const known = new RegExp(patterns.join('|') || '(?!)', 'giu');",
  "    const made = new RegExp([",
  "      /\\d{4}-\\d\\d-\\d\\d[T ]\\d\\d:\\d\\d(?::\\d\\d(?:\\.\\d+)?)?(?:Z|[+-]\\d\\d:?\\d\\d)?/, // a time",
  "      /(?<![\\w@.-])(?=[\\w.-]*\\d)(?=[\\w.-]*[A-Za-z])[\\w.-]{12,}={0,2}(?![\\w@])/, // letters and digits",
  "      /(?<![\\w@.-])(?=[\\w.-]*[a-z\\d][A-Z])[\\w.-]{20,}(?![\\w@])/, // letters, large and small ones",
  "      /(?<![\\w@.-])(?:(?=[a-f]*\\d)[\\da-f]{8,}|\\d{6,})(?![\\w@])/, // a number, or the first part of an id",
  "      /(?<![\\w@.-])(?=\\w*\\d|\\w+[A-Z])\\w{4,}(?=\\u2026|\\.{3})/, // an id that the page cut off",
  "    ].map(({ source }) => source).join('|'), 'g');",
  "    const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;",
  "    const hide = (text: string) => text.replace(known, 'xxxxxxxx').replace(made, (id) => id.replace(uuid.test(id) ? /[^-]/g : /./g, 'x'));",
  "",
  "    const texts = new Map<Text, { was: string; now: string }>();",
  "    const fields = new Set<Element>();",
  "    const coverField = (field: Element) => {",
  "      fields.add(field);",
  "      field.setAttribute('data-qadaddy-covered', '');",
  "    };",
  "    const coverText = (node: Text) => {",
  "      if (/^(?:script|style|textarea)$/i.test(node.parentNode?.nodeName ?? '') || texts.get(node)?.now === node.data) return;",
  "      const end = /^(?:\\u2026|\\.{3})/.test((node.nextSibling as Text | null)?.data ?? '') ? '\\u2026' : ''; // React has it in a text of its own",
  "      const now = hide(node.data + end).slice(0, end === '' ? undefined : -1);",
  "      if (now === node.data) return;",
  "      const editor = node.parentElement?.closest('[contenteditable]') ?? null;",
  "      if (editor !== null) return coverField(editor); // the page could save what it finds there",
  "      texts.set(node, { was: node.data, now });",
  "      node.data = now;",
  "    };",
  "    const coverAll = (node: Node) => {",
  "      if (node.nodeType === Node.TEXT_NODE) coverText(node as Text);",
  "      const { type = '', value = '', placeholder = '', shadowRoot = null } = node as HTMLInputElement;",
  "      const isField = /^(?:input|textarea)$/i.test(node.nodeName) && !/^(?:checkbox|radio)$/.test(type); // a tick shows no value",
  "      if (isField && [value, placeholder].some((text) => hide(text) !== text)) coverField(node as Element);",
  "      if (shadowRoot !== null) watch(shadowRoot);",
  "      node.childNodes.forEach(coverAll);",
  "    };",
  "    // The page can draw a part of itself anew while the picture is taken.",
  "    const observer = new MutationObserver((changes) => {",
  "      for (const { type, target, addedNodes } of changes) (type === 'characterData' ? [target] : [...addedNodes]).forEach(coverAll);",
  "    });",
  "    const watch = (root: Node) => {",
  "      observer.observe(root, { subtree: true, childList: true, characterData: true });",
  "      coverAll(root);",
  "    };",
  "    watch(document);",
  "    return () => {",
  "      observer.disconnect();",
  "      for (const [node, { was, now }] of texts) if (node.data === now) node.data = was;",
  "      for (const field of fields) field.removeAttribute('data-qadaddy-covered');",
  "    };",
  "  }, given);",
  "  const undo = await covering.catch((error) => {",
  "    if (frame.isDetached()) return null; // the page took the frame away meanwhile",
  "    throw error;",
  "  });",
  "  return async () => { await undo?.evaluate((run) => run()).catch(() => {}); }; // the page has moved on",
  "}",
  "",
];

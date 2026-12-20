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
// A page can replace what its scripts are made of, such as RegExp, and read along. So the test looks for the values, and the page only
// gives its texts and gets them back covered. A frame that the page may not read gets nothing, or it could show guesses and see which one
// is covered. The browser says which frame that is: an address does not tell about a sandbox or a frame that is just moving on.
export const PICTURES = [
  "// What the pictures need: how a text of the page is covered, and what the page is loading.",
  "type Pictures = { page: Page; hide: (text: string) => string; loading: Set<Request>; changedAt: number };",
  "",
  "function watchPictures(page: Page, given: string[]): Pictures {",
  "  const pictures: Pictures = { page, hide: hideWhatIsNew(given), loading: new Set(), changedAt: Date.now() };",
  "  const onEnd = (request: Request) => { if (pictures.loading.delete(request)) pictures.changedAt = Date.now(); };",
  "  page.on('request', (request) => { pictures.loading.add(request); pictures.changedAt = Date.now(); });",
  "  page.on('requestfinished', onEnd).on('requestfailed', onEnd);",
  "  return pictures;",
  "}",
  "",
  "// Covers what is new in each run: the values that this run was given, and all that looks like an id or like a time of a computer.",
  "function hideWhatIsNew(given: string[]): (text: string) => string {",
  `  const plain = (text: string) => text.replace(/[.*+?^\${}()|[\\]\\\\/]/g, '\\\\$&');`,
  "  // A short value can be a part of any word.",
  `  const patterns = given.map((value) => value.trim()).filter(Boolean).sort((a, b) => b.length - a.length).map((value) => (value.length < 4 ? \`(?<![\\\\p{L}\\\\p{N}])\${plain(value)}(?![\\\\p{L}\\\\p{N}])\` : plain(value)));`,
  "  const known = new RegExp(patterns.join('|') || '(?!)', 'giu');",
  "  const made = new RegExp([",
  "    /\\d{4}-\\d\\d-\\d\\d[T ]\\d\\d:\\d\\d(?::\\d\\d(?:\\.\\d+)?)?(?:Z|[+-]\\d\\d:?\\d\\d)?/, // a time",
  "    /(?<![\\w@.-])(?=[\\w.-]*\\d)(?=[\\w.-]*[A-Za-z])[\\w.-]{12,}={0,2}(?![\\w@])/, // letters and digits",
  "    /(?<![\\w@.-])(?=[\\w.-]*[a-z\\d][A-Z])[\\w.-]{20,}(?![\\w@])/, // letters, large and small ones",
  "    /(?<![\\w@.-])(?:(?=[a-f]*\\d)[\\da-f]{8,}|\\d{6,})(?![\\w@])/, // a number, or the first part of an id",
  "    /(?<![\\w@.-])(?=\\w*\\d|\\w+[A-Z])\\w{4,}(?=\\u2026|\\.{3})/, // an id that the page cut off",
  "  ].map(({ source }) => source).join('|'), 'g');",
  "  const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;",
  "  return (text) => text.replace(known, 'xxxxxxxx').replace(made, (id) => id.replace(uuid.test(id) ? /[^-]/g : /./g, 'x'));",
  "}",
  "",
  "// Compares the page with its picture. First it waits until the page has loaded nothing for half a second, but 5 seconds at most.",
  "// A difference does not stop the test, so that one run shows them all.",
  "async function look(pictures: Pictures, name: string): Promise<void> {",
  "  const { page, loading } = pictures;",
  "  const begun = Date.now();",
  "  const isLoading = () => loading.size > 0 || Date.now() - Math.max(begun, pictures.changedAt) < 500;",
  "  while (isLoading() && Date.now() < begun + 5_000) await new Promise((done) => setTimeout(done, 50));",
  "  const uncover = await cover(pictures);",
  "  try {",
  `    const mask = page.frames().map((frame) => frame.locator('input[type="password"], [data-qadaddy-covered]'));`,
  "    await expect.soft(page).toHaveScreenshot(name, { fullPage: true, mask });",
  "  } finally {",
  "    await uncover();",
  "  }",
  "}",
  "",
  "// A page can read along in what runs there, so no value goes into it: it gives its texts, and gets them back covered. It can draw a part",
  "// of itself anew while the picture is taken, so that goes on until the picture is there.",
  "async function cover({ page, hide }: Pictures): Promise<() => Promise<void>> {",
  "  // No script finds a frame in a closed part of the page, but Playwright does.",
  "  const frames = await Promise.all(page.mainFrame().childFrames().map((frame) => frame.frameElement().catch(() => null))); // it is gone",
  "  const inPage = await page.mainFrame().evaluateHandle(coverPage, frames);",
  "  const coverNext = async () => {",
  "    const texts = await inPage.evaluate(({ next }) => next());",
  "    if (texts === null) return false;",
  "    await inPage.evaluate(({ take }, covered) => take(covered), texts.map((text) => [text, hide(text)] as const));",
  "    return true;",
  "  };",
  "  await coverNext();",
  "  const rest = (async () => { while (await coverNext()); })().catch(() => {}); // the page has moved on",
  "  return async () => {",
  "    await inPage.evaluate(({ undo }) => undo()).catch(() => {}); // the page has moved on",
  "    await rest;",
  "  };",
  "}",
  "",
  "// Runs in the page. `next` gives the texts that it does not know covered yet, and waits for one after the first time. `take` gets them",
  "// covered. Each text stands there covered until `undo`, and a field is marked, so that Playwright lays a box over it.",
  "function coverPage(frames: (Node | null)[]) {",
  "  const known = new Map<string, string>();",
  "  const asked = new Set<string>();",
  "  const waiting = new Set<Node>();",
  "  let isTaken = false;",
  "  let isOver = false;",
  "  let give: ((texts: string[] | null) => void) | null = null;",
  "  const giveNext = () => {",
  "    if (give === null || (isTaken && asked.size === 0)) return;",
  "    give([...asked]);",
  "    give = null;",
  "    asked.clear();",
  "  };",
  "  const hide = (text: string, node: Node) => {",
  "    const covered = text.trim() === '' ? text : known.get(text);",
  "    if (covered !== undefined) return covered;",
  "    asked.add(text);",
  "    waiting.add(node);",
  "    return isTaken ? text.replace(/\\S/g, 'x') : text; // the picture can be taken at any time now",
  "  };",
  "",
  "  const texts = new Map<Node, { was: string; now: string }>();",
  "  const textOf = (node: Node | null) => {",
  "    const text = node?.nodeType === Node.TEXT_NODE ? (node as Text).data : '';",
  "    const changed = node === null ? undefined : texts.get(node);",
  "    return changed?.now === text ? changed.was : text;",
  "  };",
  "  const marks = new Map<Element, Set<Node>>();",
  "  const mark = (field: Element, by: Node, isCovered: boolean) => {",
  "    const all = marks.get(field) ?? new Set<Node>();",
  "    marks.set(field, all);",
  "    if (isCovered) all.add(by); else all.delete(by);",
  "    field.toggleAttribute('data-qadaddy-covered', all.size > 0);",
  "  };",
  "  const coverText = (node: Text) => {",
  "    if (/^(?:script|style|textarea)$/i.test(node.parentNode?.nodeName ?? '')) return;",
  "    const was = textOf(node);",
  "    const end = /^(?:\\u2026|\\.{3})/.test(textOf(node.nextSibling)) ? '\\u2026' : ''; // React has it in a text of its own",
  "    const now = hide(was + end, node).slice(0, end === '' ? undefined : -1);",
  "    const editor = node.parentElement?.closest('[contenteditable]') ?? null;",
  "    if (editor !== null) return mark(editor, node, now !== was); // the page could save what it finds there",
  "    if (now === node.data) return;",
  "    texts.set(node, { was, now });",
  "    node.data = now;",
  "  };",
  "",
  "  // The browser says which frame the page may not read: one from another site, or in a sandbox. Nothing goes in there, or it could show",
  "  // guesses and see which one gets covered. It is left out of the picture as a whole.",
  "  const frameTurns = new Map<Element, (isOver: boolean) => void>();",
  "  const coverFrame = (frame: HTMLIFrameElement) => {",
  "    if (frameTurns.has(frame)) return;",
  "    const { style } = frame;",
  "    const was = [style.getPropertyValue('visibility'), style.getPropertyPriority('visibility')] as const;",
  "    let isHidden = false;",
  "    const turn = (isOver: boolean) => {",
  "      const inside = frame.contentDocument ?? null;",
  "      if (inside !== null && !isOver) watch(inside);",
  "      if (isHidden === (inside === null && !isOver)) return;",
  "      isHidden = !isHidden;",
  "      if (isHidden) style.setProperty('visibility', 'hidden', 'important'); else style.setProperty('visibility', ...was);",
  "    };",
  "    frameTurns.set(frame, turn);",
  "    turn(false);",
  "  };",
  "",
  "  const coverNode = (node: Node) => {",
  "    if (node.nodeType === Node.TEXT_NODE) coverText(node as Text);",
  "    if (/^i?frame$/i.test(node.nodeName)) coverFrame(node as HTMLIFrameElement);",
  "    const { type = '', value = '', placeholder = '' } = node as HTMLInputElement;",
  "    // A tick shows no value, and a password field is covered without a look at it.",
  "    if (!/^(?:input|textarea)$/i.test(node.nodeName) || /^(?:checkbox|radio|password|hidden)$/.test(type)) return;",
  "    mark(node as Element, node, [value, placeholder].filter((text) => hide(text, node) !== text).length > 0);",
  "  };",
  "  const coverAll = (node: Node) => {",
  "    coverNode(node);",
  "    const { shadowRoot = null } = node as Element;",
  "    if (shadowRoot !== null) watch(shadowRoot);",
  "    node.childNodes.forEach(coverAll);",
  "  };",
  "  const observer = new MutationObserver((changes) => {",
  "    for (const { type, target, addedNodes } of changes) (type === 'characterData' ? [target] : [...addedNodes]).forEach(coverAll);",
  "    giveNext();",
  "  });",
  "  const watched = new Set<Node>();",
  "  const watch = (root: Node) => {",
  "    if (watched.has(root)) return;",
  "    watched.add(root);",
  "    observer.observe(root, { subtree: true, childList: true, characterData: true });",
  "    coverAll(root);",
  "    giveNext();",
  "  };",
  "  watch(document);",
  "  for (const frame of frames) if (frame !== null) coverFrame(frame as HTMLIFrameElement);",
  "  // Not all that changes is told to the observer: the value of a field, a password that is shown, a part that the page attaches later, a",
  "  // frame that moves to another site. So all is looked at again before each time that the browser draws the page.",
  "  let drawing = 0;",
  "  const lookAgain = () => {",
  "    for (const root of watched) coverAll(root);",
  "    for (const turn of frameTurns.values()) turn(false);",
  "    giveNext();",
  "    drawing = requestAnimationFrame(lookAgain);",
  "  };",
  "  drawing = requestAnimationFrame(lookAgain);",
  "",
  "  return {",
  "    next: () => new Promise<string[] | null>((done) => {",
  "      if (isOver) return done(null);",
  "      give = done;",
  "      giveNext();",
  "    }),",
  "    take: (covered: (readonly [string, string])[]) => {",
  "      if (isOver) return; // the last texts can come back after the picture",
  "      for (const [text, now] of covered) known.set(text, now);",
  "      isTaken = true;",
  "      const nodes = [...waiting];",
  "      waiting.clear();",
  "      nodes.forEach(coverNode);",
  "    },",
  "    undo: () => {",
  "      isOver = true;",
  "      give?.(null);",
  "      observer.disconnect();",
  "      cancelAnimationFrame(drawing);",
  "      for (const [node, { was, now }] of texts) if ((node as Text).data === now) (node as Text).data = was;",
  "      for (const field of marks.keys()) field.removeAttribute('data-qadaddy-covered');",
  "      for (const turn of frameTurns.values()) turn(true);",
  "    },",
  "  };",
  "}",
  "",
];

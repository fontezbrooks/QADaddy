// The recorder of clicks. `recorder` is sent to the page as text, so it uses nothing from outside itself.
// It writes down events: { at, page, kind, element: { tag, name }, locator, ref, ... }. actions.ts makes the actions of them.
// What is typed into a password field is never read: the event says `isPassword` and has no value.

import { PASSWORD_FIELD } from "./codegen.ts";
import { elementRules } from "./recorder-elements.ts";
import type { AnyElement } from "./recorder-elements.ts";
import { locatorRules } from "./recorder-locators.ts";
import type { LocatorRules, LookUpOptions } from "./recorder-locators.ts";
import type { Dialog, Locator, Row } from "./types.ts";

/**
 * An event as the recorder notes it. `ref` (which element), `field`, `isPassword` and `ways` matter only while recording.
 * It is no action: addEvents() checks each event, as the page can change anything in it, and a `value` or a `field` read
 * from an element of the page's own making can be of any kind.
 */
interface PageEvent {
  at: string;
  page: string;
  kind:
    | "open"
    | "click"
    | "fill"
    | "select"
    | "check"
    | "uncheck"
    | "frame"
    | "dialog";
  element?: { tag: string; name: string };
  ref?: string;
  locator?: Locator;
  ways?: Row[];
  field?: unknown;
  value?: unknown;
  values?: string[];
  leftAt?: string;
  isPassword?: true;
  isHost?: true;
  isBack?: true;
  type?: Dialog["type"];
  isAccepted?: boolean;
}
type Noted = Omit<PageEvent, "at" | "page" | "kind">;
/** How an element is found again. Without `locator` the rules failed on this page. */
interface FoundAgain {
  locator: Locator | undefined;
  ways?: Row[];
}
type Described = Pick<PageEvent, "element" | "ref" | "locator" | "ways">;
/** The last press of the mouse button. */
interface Press {
  el: Element;
  at: number;
  x: number;
  y: number;
  isMouse: boolean;
  isHost: boolean;
  seen: Described;
  hasMoved: boolean;
  labelClick?: Event;
  isDone: boolean;
}
/** What is typed into a field: the time and the locator at the first key, and the value at the last one. */
interface Typing {
  at: number;
  found: FoundAgain;
  value?: unknown;
  isKept?: true;
}
/** What the recorder keeps in the window. Events stored in the page come back from it, and can be anything there. */
interface Running {
  startedAt: number;
  take: (isLastTime: boolean) => unknown[];
  stop: () => void;
  lookUp: (
    el: Element,
    options?: LookUpOptions
  ) => { element: Element; locator: Locator | undefined; ways?: Row[] };
}
/** What a question of the browser is asked with, as the DOM says. */
type Texts = [message?: string, defaultValue?: string];
/** `startedAt` (ms) names the recording. With `isLast` the recorder takes itself away. */
export interface RecorderOptions {
  startedAt: number;
  isLast?: boolean;
}

/**
 * Puts the recorder into the page when it is not there, and returns the events since the last call.
 * `startedAt` (ms) names the recording. With `isLast` the recorder takes itself away and leaves nothing behind.
 * `makeLocatorOf` is `locatorRules` with the `elementRules`.
 */
const recorder = (
  {
    startedAt,
    isLast = false,
    passwordNames,
  }: RecorderOptions & { passwordNames: string },
  makeLocatorOf: () => LocatorRules
): unknown[] => {
  const SLOT: unique symbol = Symbol.for("QADaddy recorder");
  // the place in sessionStorage for events the page before could not hand over
  const STORED = "qadaddy-recorder";
  // not read for this long: DevTools was closed. Chrome slows the timer of a hidden panel to one a minute
  const LEASE_MS = 90_000;
  const MAX_NAME = 80;
  const USED = [
    "button",
    "a[href]",
    "area[href]",
    "input",
    "select",
    "textarea",
    "label",
    "summary",
    ...[
      "button",
      "link",
      "checkbox",
      "radio",
      "switch",
      "tab",
      "menuitem",
      "menuitemcheckbox",
      "menuitemradio",
      "option",
      "treeitem",
      "combobox",
    ].map((role) => `[role="${role}"]`),
  ].join(", ");
  // `change` says what was chosen
  const BY_CHANGE =
    'select, option, input[type="checkbox"], input[type="radio"]';
  const CONTROLS = "input, select, textarea, button";
  const BUTTON_INPUT =
    'input[type="submit"], input[type="button"], input[type="reset"], input[type="image"]';
  const PASSWORD_NAME = new RegExp(passwordNames, "iu");
  // a hand that moves less than this while it presses did not mean to move
  const SLOP_PX = 10;
  // a tap gives its click within this time
  const TAP_MS = 1000;

  // ---------- what the page gives, for the compiler ----------

  // The window, with the recorder under its symbol and the questions of the browser as the page may have changed them.
  const page: Window & { [SLOT]?: Running } = window;
  const dialogs: Record<Dialog["type"], (...texts: Texts) => unknown> = window;
  // A value as a regular expression reads it: as text.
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
  const isTree = (node: Node): node is Document | DocumentFragment =>
    node.nodeType === Node.DOCUMENT_NODE ||
    node.nodeType === Node.DOCUMENT_FRAGMENT_NODE;
  const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null;
  const isPointer = (event: Event): event is PointerEvent =>
    "pointerType" in event;
  // The element whose shadow root holds `node`. What another root calls its host fails as before, with a TypeError.
  const hostOf = (node: Node): Element | undefined => {
    const root = node.getRootNode();
    const host = "host" in root ? root.host : undefined;
    if (host === undefined || isElementLike(host)) {
      return host;
    }
    throw new TypeError(`Expected an element, not ${typeof host}.`);
  };
  const hasLabels = (
    el: AnyElement
  ): el is AnyElement & { labels: NodeListOf<HTMLLabelElement> | null } =>
    el.labels !== undefined;
  const hasOptions = (
    el: AnyElement
  ): el is AnyElement & {
    selectedOptions: HTMLCollectionOf<HTMLOptionElement> | null;
  } => el.selectedOptions !== undefined;

  /** Takes the stored events out of the storage. Those of another recording are dropped. */
  const takeStored = (): unknown[] => {
    try {
      const text = sessionStorage.getItem(STORED);
      if (text === null) {
        return [];
      }
      sessionStorage.removeItem(STORED);
      const stored: unknown = JSON.parse(text);
      return isObject(stored) &&
        stored.startedAt === startedAt &&
        Array.isArray(stored.events)
        ? stored.events
        : [];
    } catch {
      // a page without storage, such as a sandboxed one
      return [];
    }
  };

  const running = page[SLOT];
  if (running?.startedAt === startedAt) {
    return running.take(isLast);
  }
  if (isLast) {
    return takeStored();
  }
  running?.stop();

  const listening = new AbortController();
  const pageId = Math.random();
  const refs = new WeakMap<Element, string>();
  // field -> { at, found } at the first key, and { value } at the last one
  const typing = new WeakMap<EventTarget, Typing>();
  let typingIn: AnyElement | null = null;
  // fields that were of the type password: a "show" button changes that
  const passwords = new WeakSet<Element>();
  const watchedRoots = new WeakSet<Node>();
  // the last press of the mouse button: { el, at, x, y, isMouse, isHost, seen, hasMoved, labelClick, isDone }
  let press: Press | null = null;
  let events = takeStored();
  let readAt = Date.now();
  let frame: Element | null = null;

  // A question of the browser holds the page until it is answered. Only which button was pressed is noted, no text.
  const asking = (["alert", "confirm", "prompt"] as const).map((type) => {
    const ask = dialogs[type];
    const asked = (...texts: Texts): unknown => {
      const answer = ask.apply(window, texts);
      note("dialog", { type, isAccepted: answer !== false && answer !== null });
      return answer;
    };
    dialogs[type] = asked;
    return () => {
      if (dialogs[type] === asked) {
        dialogs[type] = ask;
      }
    };
  });

  const stop = (): void => {
    for (const putBack of asking) {
      putBack();
    }
    listening.abort();
    Reflect.deleteProperty(page, SLOT);
  };
  const on = (
    target: EventTarget,
    type: string,
    handle: (event: Event) => void
  ): void =>
    target.addEventListener(
      type,
      (event) => {
        if (Date.now() - readAt > LEASE_MS) {
          stop();
        } else {
          handle(event);
        }
      },
      { capture: true, signal: listening.signal }
    );

  // ---------- what an element is called ----------

  const textOf = (node: Node): string => {
    if (isText(node)) {
      return node.data;
    }
    return [...node.childNodes]
      .filter((child) => !isElement(child) || !child.matches(CONTROLS))
      .map(textOf)
      .join("");
  };
  const textOfIds = (el: Element, ids: string | null): string =>
    (ids ?? "")
      .split(/\s+/u)
      .filter(Boolean)
      .map((id) => {
        const root = el.getRootNode();
        return (
          (isTree(root)
            ? root.querySelector(`[id="${CSS.escape(id)}"]`)
            : undefined
          )?.textContent ?? ""
        );
      })
      .join(" ");
  // A button says its own text. What is in a field was typed, so it is no name.
  const ownText = (el: AnyElement): unknown => {
    if (el.matches(BUTTON_INPUT)) {
      return el.value || el.alt;
    }
    if (el.matches("input, select, textarea, iframe") || el.isContentEditable) {
      return "";
    }
    // innerText leaves hidden parts out, textContent does not
    const { innerText, textContent } = el;
    return innerText ?? textContent;
  };
  const altOf = (image: AnyElement | null): unknown => image?.alt;
  const nameOf = (el: AnyElement): string => {
    const reads = [
      (): unknown => el.getAttribute("aria-label"),
      () => textOfIds(el, el.getAttribute("aria-labelledby")),
      () => (hasLabels(el) ? [...(el.labels ?? [])] : []).map(textOf).join(" "),
      () => ownText(el),
      () => altOf(el.querySelector("img[alt]")),
      ...["placeholder", "title", "name"].map(
        (name) => () => el.getAttribute(name)
      ),
    ];
    for (const read of reads) {
      const name = asText(read() ?? "").replaceAll(/\s+/gu, " ");
      if (name.trim() !== "") {
        return name.trim().slice(0, MAX_NAME);
      }
    }
    return "";
  };

  // ---------- noting ----------

  const refOf = (el: Element): string => {
    const known = refs.get(el);
    if (known !== undefined) {
      return known;
    }
    const ref = `${pageId}:${Math.random()}`;
    refs.set(el, ref);
    return ref;
  };
  const rules = makeLocatorOf();
  const locatorOf = (
    el: Element,
    options?: LookUpOptions
  ): Locator | undefined => {
    try {
      return rules.locatorOf(el, options);
    } catch {
      // a page that changed what the rules need. The action is kept, and the browser test says what is missing
      return undefined;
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
  const note = (
    kind: PageEvent["kind"],
    more: Noted,
    at = Date.now()
  ): void => {
    const event: PageEvent = {
      at: new Date(at).toISOString(),
      page: location.href,
      kind,
      ...more,
    };
    events.push(event);
  };
  const describe = (
    el: AnyElement,
    { locator, ways }: FoundAgain = findAgain(el)
  ): Described => ({
    element: { tag: el.localName, name: nameOf(el) },
    ref: refOf(el),
    ...(locator === undefined ? {} : { locator }),
    ...(ways === undefined ? {} : { ways }),
  });
  const noteElement = (
    kind: PageEvent["kind"],
    el: AnyElement,
    more: Noted,
    {
      at,
      found,
    }: { at?: number | undefined; found?: FoundAgain | undefined } = {}
  ): void => note(kind, { ...describe(el, found), ...more }, at);

  // Also those inside open shadow roots, which a search of the document does not enter.
  const notePasswords = (root: Document | ShadowRoot = document): void => {
    const all: NodeListOf<AnyElement> = root.querySelectorAll("*");
    for (const el of all) {
      if (el.type === "password") {
        passwords.add(el);
      }
      if (el.shadowRoot) {
        notePasswords(el.shadowRoot);
      }
    }
  };
  const isPassword = (el: AnyElement): boolean =>
    el.type === "password" ||
    passwords.has(el) ||
    /password/iu.test(toText(el.autocomplete ?? "")) ||
    PASSWORD_NAME.test(toText(el.name)) ||
    PASSWORD_NAME.test(el.id);

  // A click in an embedded frame is not seen here. The page only notices that the frame now has the focus.
  const noteFrame = (): void => {
    const focused =
      document.activeElement?.localName === "iframe"
        ? document.activeElement
        : null;
    if (focused !== null && focused !== frame) {
      note("frame", {
        element: { tag: "iframe", name: nameOf(focused) },
        ref: refOf(focused),
      });
    }
    frame = focused;
  };

  // `path` is the element that was hit and all those around it.
  const usedIn = (path: Element[]): Element | undefined =>
    path.find((node) => node.matches(USED)) ??
    path.find((node) => node instanceof HTMLElement);
  const pathOf = (event: Event): Element[] =>
    event.composedPath().filter((node) => node instanceof Element);
  // ponytail: a closed shadow root cannot be seen from outside. An element of the page's own making that was hit
  // itself and shows no root has one, most likely. A closed root on a plain <div> goes unnoticed.
  const isHostIn = (path: Element[]): boolean => {
    const hit = there(path[0], "the element that was hit");
    return (
      hit.localName.includes("-") &&
      hit.shadowRoot === null &&
      hit === usedIn(path)
    );
  };
  const isWholePage = (
    el: Element | undefined
  ): el is undefined | HTMLHtmlElement | HTMLBodyElement =>
    !el || el.matches("html, body");
  // After a click on a label the browser clicks its field too.
  const isLabel = (
    el: Element
  ): el is HTMLLabelElement & { control: AnyElement } =>
    el.matches("label") && "control" in el && Boolean(el.control);

  // Many components act on the press: a list that opens, an option that is gone before the button is up, a tab that is
  // drawn anew. What was pressed is therefore described right here, before the page acts on it.
  const onPress = (event: Event): void => {
    press = null;
    keepTyped();
    if (
      !event.isTrusted ||
      !isPointer(event) ||
      !event.isPrimary ||
      event.button !== 0
    ) {
      return;
    }
    const at = Date.now();
    notePasswords();
    const path = pathOf(event);
    const el = usedIn(path);
    if (isWholePage(el)) {
      return;
    }
    press = {
      el,
      at,
      x: event.clientX,
      y: event.clientY,
      isMouse: event.pointerType === "mouse",
      isHost: isHostIn(path),
      seen: describe(isLabel(el) ? el.control : el),
      hasMoved: false,
      isDone: false,
    };
  };
  const forgetPress = (): void => {
    press = null;
  };
  const notePress = ({ seen, isHost, at }: Press): void =>
    note("click", { ...seen, ...(isHost ? { isHost } : {}) }, at);

  // A press that was released in its place but got no click of its own: the page changed under the mouse.
  const isChosen = ({ el, hasMoved }: Press): boolean =>
    !hasMoved &&
    el.matches(USED) &&
    !el.matches(BY_CHANGE) &&
    !isLabel(el) &&
    !el.matches(':disabled, [aria-disabled="true"]');

  // A label whose click the page took for itself: its field gets neither a click nor a change.
  const isTakenLabel = ({ el, labelClick }: Press): boolean =>
    isLabel(el) &&
    labelClick?.defaultPrevented === true &&
    !el.control.disabled;

  // The browser sends the click, if there is one, right after this event and before any timer. After a tap it can take longer.
  const onRelease = (event: Event): void => {
    if (press === null || !event.isTrusted || !isPointer(event)) {
      return;
    }
    const released = press;
    released.hasMoved =
      Math.hypot(event.clientX - released.x, event.clientY - released.y) >
      SLOP_PX;
    setTimeout(
      () => {
        if (press !== released) {
          return;
        }
        press = null;
        if (
          !released.isDone &&
          ((released.isMouse && isChosen(released)) || isTakenLabel(released))
        ) {
          notePress(released);
        }
      },
      released.isMouse ? 0 : TAP_MS
    );
  };

  const onClick = (event: Event): void => {
    if (!event.isTrusted) {
      return;
    }
    if (press === null) {
      notePasswords();
    }
    const path = pathOf(event);
    const el = usedIn(path);
    if (press !== null && el && isLabel(el)) {
      press.labelClick = event;
    }
    if (el && (el.matches(BY_CHANGE) || isLabel(el))) {
      return;
    }
    const pressed = press?.isDone ? null : press;
    if (pressed === null) {
      if (!isWholePage(el)) {
        noteElement("click", el, isHostIn(path) ? { isHost: true } : {});
      }
      return;
    }
    pressed.isDone = true;
    const isSelecting =
      pressed.hasMoved &&
      !pressed.el.matches(USED) &&
      String(getSelection()) !== "";
    if (el === pressed.el) {
      if (!isSelecting) {
        notePress(pressed);
      }
    } else if (isWholePage(el) || el.contains(pressed.el)) {
      // released over something else, so the click is on what is around both
      if (isChosen(pressed)) {
        notePress(pressed);
      } else if (!pressed.hasMoved && !isWholePage(el)) {
        noteElement("click", el, {}, { at: pressed.at });
      }
    } else {
      noteElement("click", el, isHostIn(path) ? { isHost: true } : {}, {
        at: pressed.at,
      });
    }
  };

  // A page can put another text in place of what was typed: the name that was chosen, or nothing. Then there is no `change`.
  // When there is one after all, both become one action.
  const keepTyped = (): void => {
    if (typingIn === null) {
      return;
    }
    const since = typing.get(typingIn);
    if (
      since?.value === undefined ||
      since.isKept ||
      typingIn.value === since.value
    ) {
      return;
    }
    typing.set(typingIn, { ...since, isKept: true });
    noteElement(
      "fill",
      typingIn,
      { field: typingIn.name || typingIn.id, value: since.value },
      since
    );
  };

  const onChange = (event: Event): void => {
    const [target] = event.composedPath();
    if (!event.isTrusted || !(target instanceof Element)) {
      return;
    }
    const el: AnyElement = target;
    if (!el.matches("input, select, textarea") || el.type === "file") {
      return;
    }
    if (press !== null && el.matches(BY_CHANGE)) {
      press.isDone = true;
    }
    const field = el.name || el.id;
    keepTyped();
    const since = typing.get(el);
    typing.delete(el);
    const chosen = [
      ...((hasOptions(el) ? el.selectedOptions : undefined) ?? []),
    ].map(({ label }) => label.trim());
    if (el.matches("select")) {
      noteElement("select", el, {
        field,
        value: chosen.join(", "),
        ...(el.multiple ? { values: chosen } : {}),
      });
    } else if (el.type === "checkbox" || el.type === "radio") {
      noteElement(el.checked ? "check" : "uncheck", el, {}, { at: press?.at });
    } else {
      noteElement(
        "fill",
        el,
        {
          field,
          leftAt: new Date().toISOString(),
          ...(isPassword(el)
            ? { isPassword: true }
            : { value: since?.isKept ? since.value : el.value }),
        },
        since
      );
    }
  };

  // `change` comes when the field is left. The time of the first key is kept, for the calls a page makes while you type,
  // and the locator of then, before the page shows anything about what is typed.
  // `change` also stays inside a shadow root, where the window does not get it. `input` comes out, so it shows the root.
  const onInput = (event: Event): void => {
    const [target] = event.composedPath();
    if (!event.isTrusted || !(target instanceof Element)) {
      return;
    }
    const el: AnyElement = target;
    if (el.type === "password") {
      passwords.add(el);
    }
    if (!el.matches(BY_CHANGE)) {
      const since = typing.get(el) ?? { at: Date.now(), found: findAgain(el) };
      typing.set(el, {
        at: since.at,
        found: since.found,
        ...(isPassword(el) ? {} : { value: el.value }),
      });
      typingIn = el;
    }
    const root = el.getRootNode();
    if (root === document || watchedRoots.has(root)) {
      return;
    }
    watchedRoots.add(root);
    on(root, "change", onChange);
  };

  const onPageHide = (): void => {
    noteFrame();
    const unread = [...takeStored(), ...events];
    // a page that comes back with the Back button still has this recorder
    events = [];
    if (unread.length === 0) {
      return;
    }
    try {
      sessionStorage.setItem(
        STORED,
        JSON.stringify({ startedAt, events: unread })
      );
    } catch {
      // a page without storage: these events are lost
    }
  };

  on(window, "pointerdown", onPress);
  on(window, "pointerup", onRelease);
  for (const type of ["pointercancel", "dragstart", "contextmenu"]) {
    on(window, type, forgetPress);
  }
  on(window, "click", onClick);
  on(window, "input", onInput);
  on(window, "change", onChange);
  on(window, "focusout", (event) => {
    keepTyped();
    const [target] = event.composedPath();
    if (target !== undefined) {
      typing.delete(target);
    }
  });
  on(window, "blur", (event) => {
    if (event.target === window) {
      setTimeout(noteFrame, 0);
    }
  });
  on(window, "pagehide", onPageHide);
  on(window, "pageshow", (event) => {
    if ("persisted" in event && event.persisted) {
      note("open", { isBack: true });
    }
  });

  // For a test of the locator rules: what a click on `el` would be noted for. `options` are those of the rules.
  const lookUp = (
    el: Element,
    options?: LookUpOptions
  ): ReturnType<Running["lookUp"]> => {
    const path: Element[] = [];
    for (
      let node: Element | null = el;
      node !== null;
      node = node.parentElement ?? hostOf(node) ?? null
    ) {
      path.push(node);
    }
    const used = there(usedIn(path), "an element that can be used");
    const element = isLabel(used) ? used.control : used;
    return {
      element,
      locator: locatorOf(element, options),
      ...(options?.hasWays ? { ways: findAgain(element).ways ?? [] } : {}),
    };
  };

  const take = (isLastTime: boolean): unknown[] => {
    readAt = Date.now();
    noteFrame();
    keepTyped();
    const unread = [...takeStored(), ...events];
    events = [];
    if (isLastTime) {
      stop();
    }
    return unread;
  };

  notePasswords();
  frame =
    document.activeElement?.localName === "iframe"
      ? document.activeElement
      : null;
  // The time this page began to load, so that its first calls come after it. Rounded up, so that it is always after the
  // click that loaded the page. Not performance.timeOrigin: that clock drifts from Date.now() when the computer sleeps.
  const [navigation]: (PerformanceEntry & { type?: unknown })[] =
    performance.getEntriesByType("navigation");
  const isBack = navigation?.type === "back_forward";
  note(
    "open",
    isBack ? { isBack } : {},
    Math.max(startedAt, Date.now() + 1 - Math.floor(performance.now()))
  );
  const slot: Running = { startedAt, take, stop, lookUp };
  Object.defineProperty(window, SLOT, { value: slot, configurable: true });
  return take(false);
};

/** The expression that the panel evaluates in the page. See `recorder` for the options. */
export const recorderCall = (options: RecorderOptions): string =>
  `(${recorder})(${JSON.stringify({ ...options, passwordNames: PASSWORD_FIELD.source })}, () => (${locatorRules})((${elementRules})()))`;

// The elements of panel.html, and the small parts of the page that panel.ts puts together. Nothing here keeps state or touches chrome.*.

import { childOf, itemAt } from "./lib/browser-plan.ts";
import { cookieNote, howToRun } from "./lib/codegen.ts";
import { expected, formFields, parseJson } from "./lib/correlate.ts";
import { withEnding } from "./lib/endings.ts";
import { parseFields } from "./lib/fields.ts";
import { GENERATORS } from "./lib/recording.ts";
import type { RefusalTest } from "./lib/refusal-test.ts";
import type { DEFAULT_STATUSES } from "./lib/refusals.ts";
import { KINDS, parseStatuses } from "./lib/refusals.ts";
import type {
  Choices,
  HowToRun,
  JsonPath,
  Link,
  Place,
  Step,
  TypedValue,
} from "./lib/types.ts";

const MAX_VALUE_CHARS = 18;
const MAX_TYPED_CHARS = 40;
const MAX_PLACES = 4;
// how long the address of a download stays valid
const DOWNLOAD_MS = 10_000;

/** The element of panel.html with this id, of this kind. Without it the panel cannot work, so it says at once which one is missing. */
const element = <T extends HTMLElement>(id: string, kind: new () => T): T => {
  const found = document.querySelector(`#${id}`);
  if (found instanceof kind) {
    return found;
  }
  throw new Error(`panel.html has no ${kind.name} with the id "${id}".`);
};
const input = (id: string): HTMLInputElement => element(id, HTMLInputElement);
const button = (id: string): HTMLButtonElement =>
  element(id, HTMLButtonElement);
const box = (id: string): HTMLElement => element(id, HTMLElement);
export const ui = {
  clicks: input("clicks"),
  clicksNote: box("clicks-note"),
  origins: input("origins"),
  seconds: input("seconds"),
  toggle: button("toggle"),
  reloadRecord: button("reload-record"),
  clear: button("clear"),
  status: box("status"),
  hidden: box("hidden"),
  save: button("save"),
  exportMocks: button("export-mocks"),
  exportOpenApi: button("export-openapi"),
  exportPostman: button("export-postman"),
  open: button("open"),
  file: input("file"),
  saved: box("saved"),
  redactNote: box("redact-note"),
  skipFields: input("skip-fields"),
  skipFieldsRow: box("skip-fields-row"),
  visual: input("visual"),
  visualRow: box("visual-row"),
  accessibility: input("accessibility"),
  accessibilityRow: box("accessibility-row"),
  steps: box("steps"),
  cleanUpNote: box("clean-up-note"),
  links: box("links"),
  unlinked: box("unlinked"),
  note: box("note"),
  typed: box("typed"),
  typedNote: box("typed-note"),
  outputNote: box("output-note"),
  redact: input("redact"),
  copy: button("copy"),
  saveValues: button("save-values"),
  copied: box("copied"),
  run: box("run"),
  output: element("output", HTMLTextAreaElement),
  refusalsRow: box("refusals-row"),
  openCalls: input("open-calls"),
  statusesError: box("statuses-error"),
  refusalNotes: box("refusal-notes"),
  statuses: {
    noSignIn: input("statuses-noSignIn"),
    noToken: input("statuses-noToken"),
    otherUser: input("statuses-otherUser"),
  } satisfies Record<keyof typeof DEFAULT_STATUSES, HTMLInputElement>,
};

export const el = <Tag extends keyof HTMLElementTagNameMap>(
  tag: Tag,
  props: Partial<HTMLElementTagNameMap[Tag]> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[Tag] => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

export const shorten = (value: string): string =>
  value.length > MAX_VALUE_CHARS
    ? `${value.slice(0, MAX_VALUE_CHARS)}…`
    : value;
export const jsonPath = (path: JsonPath): string =>
  path
    .map((key) => (typeof key === "number" ? `[${key}]` : `.${key}`))
    .join("");

export const describeTarget = (
  { toStep, where, at }: Place & { toStep: number },
  steps: Step[]
): string => {
  if (where === "path") {
    return `step ${toStep + 1} URL path`;
  }
  if (where === "query") {
    return `step ${toStep + 1} query "${[...new URL(itemAt(steps, toStep).url).searchParams.keys()][at]}"`;
  }
  if (where === "header") {
    return `step ${toStep + 1} header "${itemAt(itemAt(steps, toStep).headers, at).name}"`;
  }
  if (where === "form") {
    return `step ${toStep + 1} form field "${itemAt(expected(formFields(itemAt(steps, toStep)) ?? undefined, "a form body").fields, at).name}"`;
  }
  return `step ${toStep + 1} body ${jsonPath(at)}`;
};

// ---------- the typed values ----------

const shortTyped = (text: string): string =>
  text.length > MAX_TYPED_CHARS ? `${text.slice(0, MAX_TYPED_CHARS)}…` : text;

const typedItem = (
  { value, isTicked, places }: TypedValue,
  steps: Step[],
  onTick: (value: string, isTicked: boolean) => void
): HTMLLIElement => {
  const sent = withEnding(value, [{ value }])
    .map((piece) =>
      typeof piece === "string" ? shortTyped(piece) : "qadaddy-…"
    )
    .join("");
  const named = places
    .slice(0, MAX_PLACES)
    .map((place) => describeTarget(place, steps));
  const more = places.length - named.length;
  return el(
    "li",
    {},
    el(
      "label",
      { className: "inline" },
      el("input", {
        type: "checkbox",
        value,
        checked: isTicked,
        onchange: (event) => onTick(value, isChecked(event.target)),
      }),
      el(
        "span",
        { className: "what" },
        el("code", {}, shortTyped(value)),
        ", sent as ",
        el("code", {}, sent),
        `: ${named.join(", ")}${more === 0 ? "" : ` and ${more} more place${more === 1 ? "" : "s"}`}`
      )
    )
  );
};

/** Draws the list of typed values. The box that has the focus keeps it, because a tick draws the list again. */
export const renderTyped = (
  typed: TypedValue[],
  steps: Step[],
  isByGuess: boolean,
  onTick: (value: string, isTicked: boolean) => void
): void => {
  const boxes = (): HTMLInputElement[] => [
    ...ui.typed.querySelectorAll("input"),
  ];
  const focused = boxes().find((one) => one === document.activeElement)?.value;
  ui.typed.replaceChildren(
    ...(typed.length === 0
      ? [el("li", { className: "muted" }, "No typed values found.")]
      : typed.map((one) => typedItem(one, steps, onTick)))
  );
  boxes()
    .find(({ value }) => value === focused)
    ?.focus();
  ui.typedNote.textContent =
    isByGuess && typed.length > 0
      ? "No recorded click or key says what was typed here, or a part of the page was in an embedded frame. So this list is a guess: tick only what a person typed."
      : "";
};

// ---------- saving and opening ----------

// The choices for the refusal test. An empty box means the statuses that it shows.
export const currentRefusals = (): Choices => ({
  statuses: Object.fromEntries(
    KINDS.map(({ id }): [string, number[]] => [
      id,
      parseStatuses(ui.statuses[id].value).statuses,
    ]).filter(([, statuses]) => statuses.length > 0)
  ),
  openCalls: parseFields(ui.openCalls.value),
});

// A plain download link needs no permission. showSaveFilePicker is refused in a DevTools panel.
export const download = (name: string, text: string): void => {
  const href = URL.createObjectURL(
    new Blob([text], { type: "application/json" })
  );
  el("a", { href, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(href), DOWNLOAD_MS);
};

// What a caught error says, as `${error.message}` read it. All that is thrown here is an Error, which the compiler cannot know.
export const messageOf = (error: unknown): string =>
  `${typeof error === "object" && error !== null && "message" in error ? error.message : undefined}`;

// ---------- rendering ----------

export const requestCount = (count: number, word = ""): string =>
  `${count} ${word}request${count === 1 ? "" : "s"}`;

// What a request is, in words. With several addresses the path alone does not say where it went, and in
// GraphQL every path is the same, so the operation is named.
const requestText = (
  { method, url, body }: Step,
  isOneAddress: boolean
): string => {
  const { origin, pathname, search } = new URL(url);
  const operation = childOf(parseJson(body), "operationName");
  return `${method} ${isOneAddress ? "" : origin}${pathname}${search}${typeof operation === "string" ? ` ${operation}` : ""}`;
};

export const removeButton = (
  title: string,
  ariaLabel: string,
  onclick: () => void
): HTMLButtonElement =>
  el(
    "button",
    { type: "button", className: "remove", title, ariaLabel, onclick },
    "×"
  );

/** A step in the list. `more` comes under it. */
export const stepItem = (
  step: Step,
  index: number,
  { isOneAddress, onRemove }: { isOneAddress: boolean; onRemove: () => void },
  ...more: HTMLElement[]
): HTMLLIElement => {
  const request = [
    el("code", {}, requestText(step, isOneAddress)),
    el(
      "span",
      { className: step.status >= 400 ? "error" : "muted" },
      ` → ${step.status}`
    ),
  ];
  // A step the script cannot replay is struck through, and the reason is written out: a strike-through alone is not read aloud.
  return el(
    "li",
    { className: step.leftOut ? "left-out" : "" },
    ...(step.leftOut
      ? [
          el("s", {}, ...request),
          el("span", {}, ` Left out of the script: ${step.leftOut}.`),
        ]
      : request),
    ...(step.bodyLost && !step.leftOut
      ? [
          el(
            "span",
            {},
            " Chrome did not deliver its response body, so no later step can take a value from it."
          ),
        ]
      : []),
    removeButton(
      "Leave this request out of the script",
      `Remove step ${index + 1}`,
      onRemove
    ),
    ...more
  );
};

const callCount = (count: number): string =>
  `${count} call${count === 1 ? "" : "s"}`;

// What the refusal test sends, and what it cannot test, one line each.
const refusalLines = ({
  run,
  calls,
  notes,
  noSignIn,
  summary,
  second,
}: RefusalTest): string[] => {
  const count = (mark: string): number =>
    calls.filter(({ kind }) => kind === mark).length;
  const sent: [number, string][] = [
    [count("no sign-in"), "without sign-in"],
    [count("no CSRF token"), "without the CSRF token"],
    [
      second.calls,
      "as another user, with the account in QADADDY_EMAIL_2 and QADADDY_PASSWORD_2",
    ],
  ];
  const missing = noSignIn === "" ? [] : [noSignIn];
  if (run === null) {
    return [...missing, ...notes.map((note) => `Not tested: ${note}`)];
  }
  return [
    ...missing,
    `Sends ${sent
      .filter(([number]) => number > 0)
      .map(([number, how]) => `${callCount(number)} ${how}`)
      .join(
        ", "
      )}. One that is not refused does its work: use a test system only, with accounts made for testing.`,
    summary,
    ...(second.reason === ""
      ? []
      : [`Not tested as another user: ${second.reason}`]),
    ...notes.map((note) => `Not tested: ${note}`),
  ];
};

export const renderRefusals = (script: RefusalTest | null): void => {
  ui.refusalsRow.hidden = script === null;
  const invalid = KINDS.flatMap(
    ({ id }) => parseStatuses(ui.statuses[id].value).invalid
  );
  ui.statusesError.textContent =
    invalid.length === 0
      ? ""
      : `Not the status of a refusal: ${invalid.join(", ")}. 2xx, 400, 408, 422, 429 and 5xx never count as one.`;
  ui.refusalNotes.replaceChildren(
    ...(script === null ? [] : refusalLines(script)).map((line) =>
      el("li", {}, line)
    )
  );
};

// The output that is chosen: the value of the radio button that is checked. Without one, reading it fails as before.
export const chosenLanguage = (): string => {
  const chosen = document.querySelector('input[name="language"]:checked');
  if (chosen instanceof HTMLInputElement) {
    return chosen.value;
  }
  throw new TypeError("No output is chosen.");
};

// The script of a plain generator. A value of panel.html that names none fails as calling it did before.
export const isGenerated = (
  language: string
): language is keyof typeof GENERATORS => Object.hasOwn(GENERATORS, language);
export const generated = (
  language: string,
  steps: Step[],
  links: Link[],
  options: {
    redact: boolean;
    skipFields: string[];
    typed: TypedValue[];
    cleanUp: number[];
    readsValues: boolean;
  }
): { text: string; run: HowToRun | null; note: string } => {
  if (!isGenerated(language)) {
    throw new TypeError(`No output is called ${language}.`);
  }
  return {
    text: GENERATORS[language](steps, links, options),
    run: howToRun(language, steps, links, options),
    note: cookieNote(steps),
  };
};

// Whether the box of a link is ticked: the target of its change event.
export const isChecked = (target: EventTarget | null): boolean =>
  target instanceof HTMLInputElement && target.checked;

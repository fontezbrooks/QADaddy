// The DevTools panel: the only file (with devtools.ts) that touches chrome.*.
// Recording stores raw HAR entries; everything shown is derived from them by the pure modules in lib/.

import {
  actionNote,
  actionText,
  addEvents,
  callsByAction,
  withVariables,
} from "./lib/actions.ts";
import { itemAt } from "./lib/browser-plan.ts";
import { cleanUpCalls } from "./lib/clean-up.ts";
import {
  blockerAdvice,
  blockers,
  cookieNote,
  hardCoded,
} from "./lib/codegen.ts";
import { expected } from "./lib/correlate.ts";
import { parseFields } from "./lib/fields.ts";
import { addEntry, hiddenOrigins, originOf, parseOrigins } from "./lib/har.ts";
import { recorderCall } from "./lib/recorder.ts";
import {
  browserTest,
  chainOf,
  fileName,
  fromHar,
  refusalTest,
  toHar,
  typedValues,
} from "./lib/recording.ts";
import { DEFAULT_STATUSES, KINDS } from "./lib/refusals.ts";
import { isGuess } from "./lib/typed-values.ts";
import type { Entry, RecordedAction, Recording } from "./lib/types.ts";
import {
  cleanUpBox,
  cleanUpNote,
  keepingFocus,
  markedEntries,
  marksOf,
  withMark,
} from "./panel-clean-up.ts";
import { exportMocks } from "./panel-mocks.ts";
import {
  reloadAndRecord,
  takeEarlierCalls,
  takeRequest,
} from "./panel-network.ts";
import { exportOpenApi } from "./panel-openapi.ts";
import {
  ui,
  el,
  shorten,
  stepItem,
  jsonPath,
  describeTarget,
  currentRefusals,
  download,
  messageOf,
  requestCount,
  removeButton,
  renderRefusals,
  renderTyped,
  chosenLanguage,
  generated,
  isChecked,
  isGenerated,
} from "./panel-parts.ts";
import { exportPostman } from "./panel-postman.ts";
import { isValuesOff, saveValues } from "./panel-values.ts";

const TICK_MS = 1000;
const RENDER_DELAY_MS = 100;
// how often the clicks are fetched from the page
const CLICKS_MS = 100;
// after Stop, while a page is still loading
const LAST_CLICKS_TRIES = 100;

interface Message {
  text: string;
  isError: boolean;
}
type Timer = ReturnType<typeof setInterval>;
interface State {
  entries: Entry[];
  actions: RecordedAction[];
  disabledLinks: Set<string>;
  uniqueValues: Set<string>;
  cleanUp: Set<Entry>;
  isCleaned: boolean;
  session: object;
  saved: Message;
  isRecording: boolean;
  hasRecorded: boolean;
  stopAt: number | null;
  timer: Timer | null;
  error: string;
  clicksFrom: number | null;
  clicksTimer: Timer | null;
  clicksError: string;
  isFinishing: boolean;
}

const NO_MESSAGE: Message = { text: "", isError: false };
const REPEATED_ROWS =
  'A repeated row, such as one of two rooms with an "Add" button each, is found by the id of its record. The file keeps that id and nothing else of the row. When the row shows no id that an answer returned, the test can press in another row.';
const LOAD_TEST =
  "Many users repeat the chain at the same time and make real records: use a test system only. The script never holds a secret, also when Redact secrets is off.";
/** What is said under the command of an output. */
const OUTPUT_NOTES = new Map([
  ["browser", REPEATED_ROWS],
  ["k6", LOAD_TEST],
]);

// All panel state. Replaced, never mutated in place.
// `isCleaned` is set for an opened file whose secrets were removed. `session` is a new object for each recording and
// each opened file, so that a call of an earlier one that arrives late is not added. `saved` is what Save or Open said.
// `clicksFrom` is the time since which clicks are recorded, and the name the recorder in the page goes by; null without it.
// `isFinishing` is true after Stop until the last clicks are there. A file saved before that would miss them.
let state: State = {
  entries: [],
  actions: [],
  disabledLinks: new Set(),
  uniqueValues: new Set(),
  cleanUp: new Set(),
  isCleaned: false,
  session: {},
  saved: NO_MESSAGE,
  isRecording: false,
  hasRecorded: false,
  stopAt: null,
  timer: null,
  error: "",
  clicksFrom: null,
  clicksTimer: null,
  clicksError: "",
  isFinishing: false,
};

const setState = (patch: Partial<State>): void => {
  state = { ...state, ...patch };
  render();
};

// Calls arrive in bursts, and each render goes through the whole recording: one render serves a burst.
// Every render takes the place of one that is waiting, so nothing draws the list again after Stop has drawn it.
let pendingRender: ReturnType<typeof setTimeout> | null = null;
const renderSoon = (): void => {
  pendingRender ??= setTimeout(render, RENDER_DELAY_MS);
};
const dropPendingRender = (): void => {
  clearTimeout(pendingRender ?? undefined);
  pendingRender = null;
};

// ---------- recording ----------

// Only a call of this recording is added: one of an earlier recording can arrive late.
const keepEntry = (entry: Entry, session: object): void => {
  if (session !== state.session) {
    return;
  }
  state = { ...state, entries: addEntry(state.entries, entry) };
  renderSoon();
};

const onRequestFinished = (request: chrome.devtools.network.Request): void => {
  const { session } = state;
  takeRequest(request, (entry) => keepEntry(entry, session));
};

// One small `eval` puts the recorder into the page when it is not there, and returns the new events. That alone survives
// page loads. While a page is loading Chrome holds every `eval` and then fails it: the next one gets the events.
// Only a recording with clicks fetches them, so `clicksFrom` is a time here.
const fetchClicks = ({
  clicksFrom = state.clicksFrom,
  isLast = false,
  tries = 1,
}: {
  clicksFrom?: number | null;
  isLast?: boolean;
  tries?: number;
} = {}): void => {
  chrome.devtools.inspectedWindow.eval<unknown>(
    recorderCall({
      startedAt: expected(
        clicksFrom ?? undefined,
        "the time the clicks are recorded since"
      ),
      isLast,
    }),
    (events, failure) => {
      const isOurs = clicksFrom === state.clicksFrom;
      if (isOurs) {
        addClicks(
          Array.isArray(events) ? events : [],
          failure?.isException
            ? expected(String(failure.value).split("\n")[0], "a line")
            : ""
        );
      }
      if (!isLast) {
        return;
      }
      // Nothing may stay behind in the page, so the last one has to arrive. A new recording cleans up by itself.
      if (failure?.isError && tries < LAST_CLICKS_TRIES && !state.isRecording) {
        setTimeout(fetchClicks, CLICKS_MS, {
          clicksFrom,
          isLast,
          tries: tries + 1,
        });
      } else if (isOurs) {
        setState({ isFinishing: false });
      }
    }
  );
};

// What the page gave back. Any page can give anything: addEvents() keeps only what is an event.
const addClicks = (events: unknown[], clicksError: string): void => {
  if (events.length === 0 && clicksError === state.clicksError) {
    return;
  }
  state = { ...state, actions: addEvents(state.actions, events), clicksError };
  renderSoon();
};

const stopRecording = (): void => {
  if (!state.isRecording) {
    return;
  }
  chrome.devtools.network.onRequestFinished.removeListener(onRequestFinished);
  clearInterval(state.timer ?? undefined);
  clearInterval(state.clicksTimer ?? undefined);
  const isFinishing = state.clicksFrom !== null;
  setState({
    isRecording: false,
    stopAt: null,
    timer: null,
    clicksTimer: null,
    isFinishing,
  });
  if (isFinishing) {
    fetchClicks({ isLast: true });
  }
};

// `withEarlier`: also the calls the open page made before, which Reload and record does not want. False when nothing started.
const startRecording = (withEarlier = true): boolean => {
  const text = ui.seconds.value.trim();
  const seconds = Number(text);
  if (text !== "" && !(Number.isFinite(seconds) && seconds > 0)) {
    setState({
      error:
        "The timer must be a number of seconds greater than 0, or empty for no timer.",
    });
    return false;
  }
  chrome.devtools.network.onRequestFinished.addListener(onRequestFinished);
  const listenedAt = Date.now();
  const stopAt = text === "" ? null : Date.now() + seconds * 1000;
  const timer = setInterval(
    () =>
      stopAt !== null && Date.now() >= stopAt ? stopRecording() : render(),
    TICK_MS
  );
  const clicksTimer = ui.clicks.checked
    ? setInterval(fetchClicks, CLICKS_MS)
    : null;
  setState({
    entries: [],
    actions: [],
    disabledLinks: new Set(),
    uniqueValues: new Set(),
    cleanUp: new Set(),
    isCleaned: false,
    session: {},
    saved: NO_MESSAGE,
    isRecording: true,
    hasRecorded: true,
    stopAt,
    timer,
    error: "",
    clicksFrom: ui.clicks.checked ? Date.now() : null,
    clicksTimer,
    clicksError: "",
    isFinishing: false,
  });
  const { session } = state;
  if (withEarlier) {
    takeEarlierCalls(listenedAt, (entry) => keepEntry(entry, session));
  }
  if (ui.clicks.checked) {
    fetchClicks();
  }
  return true;
};

// While recording, the list starts again on the page that is open now.
const clearRecording = (): void => {
  const clicksFrom =
    state.isRecording && state.clicksFrom !== null ? Date.now() : null;
  setState({
    entries: [],
    actions: [],
    disabledLinks: new Set(),
    uniqueValues: new Set(),
    cleanUp: new Set(),
    isCleaned: false,
    saved: NO_MESSAGE,
    hasRecorded: false,
    error: "",
    clicksFrom,
    clicksError: "",
    isFinishing: false,
  });
};

// ---------- saving and opening ----------

const currentRecording = (): Recording => {
  const { origins } = parseOrigins(ui.origins.value);
  return {
    entries: state.entries,
    origins,
    untickedLinks: [...state.disabledLinks],
    skipFields: parseFields(ui.skipFields.value),
    uniqueValues: [...state.uniqueValues],
    cleanUp: marksOf(state.cleanUp, state.entries, origins),
    refusals: currentRefusals(),
    actions: state.actions,
    isCleaned: state.isCleaned,
  };
};

const savedMessage = (
  name: string,
  count: number,
  { removed, isSameScript }: { removed: number; isSameScript: boolean }
): Message => {
  const done = state.actions.length;
  const start = `Saved ${requestCount(count)}${done === 0 ? "" : ` and ${done} action${done === 1 ? "" : "s"}`} as ${name}.`;
  if (!state.isCleaned && !ui.redact.checked) {
    return {
      text: `${start} This file holds your password, cookies and tokens. Do not share it.`,
      isError: true,
    };
  }
  const secrets = state.isCleaned
    ? "Its secrets were removed before."
    : `${removed} secret${removed === 1 ? " was" : "s were"} removed.`;
  const text = `${start} ${secrets} Names, email addresses and other values are still in it.`;
  return isSameScript
    ? { text, isError: false }
    : {
        text: `${text} A step sends a removed secret as it was recorded. Scripts made from this file will send a stand-in there, or leave it out.`,
        isError: true,
      };
};

const saveRecording = (): void => {
  try {
    const recording = currentRecording();
    const name = fileName(recording);
    const har = toHar(recording, {
      version: chrome.runtime.getManifest().version,
      redact: ui.redact.checked,
    });
    download(name, har.text);
    setState({
      saved: savedMessage(name, chainOf(recording).steps.length, har),
    });
  } catch (error) {
    setState({
      saved: {
        text: `Could not save the recording: ${messageOf(error)}`,
        isError: true,
      },
    });
  }
};

const openRecording = async (): Promise<void> => {
  const [file] = expected(
    ui.file.files ?? undefined,
    "the files of a file field"
  );
  if (!file) {
    return;
  }
  try {
    const opened = fromHar(await file.text());
    const {
      entries,
      origins,
      untickedLinks,
      skipFields,
      uniqueValues,
      refusals,
      actions,
      isCleaned,
    } = opened;
    ui.origins.value = origins.join(", ");
    ui.skipFields.value = skipFields.join(", ");
    ui.openCalls.value = refusals.openCalls.join(", ");
    for (const { id } of KINDS) {
      ui.statuses[id].value = (refusals.statuses[id] ?? []).join(", ");
    }
    setState({
      entries,
      actions,
      disabledLinks: new Set(untickedLinks),
      uniqueValues: new Set(uniqueValues),
      cleanUp: markedEntries(opened),
      isCleaned,
      session: {},
      hasRecorded: true,
      error: "",
      clicksFrom: null,
      clicksError: "",
      isFinishing: false,
      saved: { text: `Opened ${file.name}.`, isError: false },
    });
  } catch (error) {
    setState({
      saved: {
        text: `Could not open ${file.name}: ${messageOf(error)}`,
        isError: true,
      },
    });
  }
  // or choosing the same file again would not be noticed
  ui.file.value = "";
};

// ---------- rendering ----------

const statusText = (
  count: number,
  leftOut: number,
  hiddenCount: number,
  invalidOrigins: string[]
): string => {
  if (state.error) {
    return state.error;
  }
  if (invalidOrigins.length > 0) {
    return `Not a valid origin: ${invalidOrigins.join(", ")}. Use the form https://example.com`;
  }
  const requests = `${requestCount(count)} kept${leftOut === 0 ? "" : `, ${leftOut} of them left out of the script`}${hiddenCount === 0 ? "" : `, ${hiddenCount} hidden by "Origins to keep"`}`;
  if (!state.isRecording && !state.hasRecorded) {
    return "Not recording. Press Start, then use the page.";
  }
  if (!state.isRecording) {
    return `Stopped. ${requests}.${count + hiddenCount === 0 ? " Only fetch and XHR calls are recorded." : ""}`;
  }
  const left =
    state.stopAt === null
      ? ""
      : ` ${Math.max(0, Math.ceil((state.stopAt - Date.now()) / 1000))} s left.`;
  return `Recording…${left} ${requests}.`;
};

const removeEntry = (entry: Entry): void => {
  // Link keys hold step numbers, which shift when a step goes, so the unticked set is reset.
  setState({
    entries: state.entries.filter((candidate) => candidate !== entry),
    disabledLinks: new Set(),
  });
};

const removeAction = (index: number): void =>
  setState({ actions: state.actions.toSpliced(index, 1) });

// Adds an address to the filter. The calls are already recorded, so they show at once.
const keepOrigin = (origin: string): void => {
  ui.origins.value = [ui.origins.value.trim().replace(/,$/u, ""), origin].join(
    ", "
  );
  render();
};

const toggleLink = (key: string, isEnabled: boolean): void => {
  const disabledLinks = new Set(state.disabledLinks);
  if (isEnabled) {
    disabledLinks.delete(key);
  } else {
    disabledLinks.add(key);
  }
  setState({ disabledLinks });
};

const toggleTyped = (value: string, isTicked: boolean): void => {
  const others = [...state.uniqueValues].filter((other) => other !== value);
  setState({ uniqueValues: new Set(isTicked ? [...others, value] : others) });
};

// An action with the calls it made in a list of its own, which goes on with the numbers of the steps.
const actionItem = (
  actions: RecordedAction[],
  index: number,
  firstStep: number | undefined,
  calls: HTMLLIElement[]
): HTMLLIElement => {
  const text = actionText(itemAt(actions, index));
  const note = actionNote(actions, index);
  return el(
    "li",
    { className: "action" },
    el(
      "span",
      {
        className:
          itemAt(actions, index).kind === "frame" ? "what error" : "what",
      },
      text
    ),
    ...(note === ""
      ? []
      : [" ", el("span", { className: "note muted" }, note)]),
    removeButton("Remove this action from the list", `Remove: ${text}`, () =>
      removeAction(index)
    ),
    ...(calls.length === 0
      ? []
      : [
          el(
            "ol",
            { start: expected(firstStep, "the number of the first call") + 1 },
            ...calls
          ),
        ])
  );
};

const render = (): void => {
  dropPendingRender();
  const { origins, invalid } = parseOrigins(ui.origins.value);
  const recording = currentRecording();
  const chain = chainOf(recording);
  const { kept, steps, links, activeLinks, unlinked } = chain;
  const cleaning = cleanUpCalls(chain, recording.cleanUp);
  const language = chosenLanguage();

  const hidden = hiddenOrigins(state.entries, origins);
  const isOneAddress =
    new Set(steps.map(({ url }) => originOf(url))).size === 1;

  ui.toggle.textContent = state.isRecording
    ? "Stop recording"
    : "Start recording";
  ui.status.textContent = statusText(
    steps.length,
    steps.filter(({ leftOut }) => leftOut).length,
    hidden.reduce((sum, { count }) => sum + count, 0),
    invalid
  );
  ui.status.className = state.error || invalid.length > 0 ? "error" : "";
  ui.clicks.disabled = state.isRecording;
  ui.clicksNote.textContent =
    state.clicksError === ""
      ? ""
      : `Clicks on this page are not recorded: ${state.clicksError}`;
  const isBusy = state.isRecording || state.isFinishing;
  ui.save.disabled = isBusy || steps.length + state.actions.length === 0;
  ui.exportMocks.disabled = isBusy || steps.length === 0;
  ui.exportOpenApi.disabled = ui.exportMocks.disabled;
  ui.exportPostman.disabled = ui.exportMocks.disabled;
  ui.reloadRecord.disabled = state.isRecording;
  ui.open.disabled = state.isRecording;
  ui.saved.textContent = state.saved.text;
  ui.saved.className = state.saved.isError ? "error" : "";
  // Its stand-ins must not become the default values of a script.
  ui.redact.disabled = state.isCleaned;
  ui.redact.checked ||= state.isCleaned;
  ui.redactNote.textContent = state.isCleaned
    ? "The opened file has no secrets to show."
    : "";

  ui.hidden.replaceChildren(
    ...hidden.map(({ origin, count }) =>
      el(
        "li",
        {},
        `${requestCount(count, "hidden ")} to `,
        el("code", {}, origin),
        " ",
        el(
          "button",
          {
            type: "button",
            className: "keep",
            title: 'Add this address to "Origins to keep"',
            ariaLabel: `Keep ${origin}`,
            onclick: () => keepOrigin(origin),
          },
          "Keep"
        )
      )
    )
  );

  const actions = withVariables(state.actions, steps, activeLinks);
  const { before, byAction } = callsByAction(actions, kept);
  const itemOf = (index: number): HTMLLIElement => {
    const entry = itemAt(kept, index);
    const call = cleaning.find((one) => one.index === index);
    const onMark = (isMarked: boolean): void =>
      setState({ cleanUp: withMark(state.cleanUp, entry, isMarked) });
    return stepItem(
      itemAt(steps, index),
      index,
      { isOneAddress, onRemove: () => removeEntry(entry) },
      ...(call ? [cleanUpBox(call, onMark)] : [])
    );
  };
  const stepItems = (indexes: number[]): HTMLLIElement[] =>
    indexes.map((index) => itemOf(index));
  keepingFocus(() =>
    ui.steps.replaceChildren(
      ...stepItems(before),
      ...byAction.map((calls, index) =>
        actionItem(actions, index, calls[0], stepItems(calls))
      )
    )
  );
  ui.cleanUpNote.textContent = cleanUpNote(cleaning, isGenerated(language));

  ui.links.replaceChildren(
    ...(links.length === 0
      ? [el("li", { className: "muted" }, "No links detected yet.")]
      : links.map((link) =>
          el(
            "li",
            {},
            el(
              "label",
              { className: "inline" },
              el("input", {
                type: "checkbox",
                checked: !state.disabledLinks.has(link.key),
                onchange: (event) =>
                  toggleLink(link.key, isChecked(event.target)),
              }),
              el(
                "span",
                {},
                `${describeTarget(link, steps)} ← step ${link.fromStep + 1} response `,
                el("code", {}, jsonPath(link.fromPath)),
                ` (recorded value ${shorten(link.value)})`
              )
            )
          )
        ))
  );

  const typed = typedValues(recording);
  renderTyped(typed, steps, isGuess(state.actions), toggleTyped);
  const newInEachRun = new Set(
    typed.flatMap(({ isTicked, places }) =>
      isTicked ? places.map(({ key }) => key) : []
    )
  );

  const options = {
    redact: ui.redact.checked,
    skipFields: recording.skipFields,
    typed,
    cleanUp: cleaning.flatMap(({ index, isUsed }) => (isUsed ? [index] : [])),
    // The panel offers the file of these values (Save values), so a script that must not hold one reads it from there.
    readsValues: true,
  };
  ui.saveValues.disabled = isValuesOff(ui.exportMocks.disabled, recording);
  const isBrowser = language === "browser";

  // A step that is sent needs a value only a left-out step returned: the script stops before its first request.
  // In the browser test the page sends its calls itself, so neither list is about it.
  const blocking = isBrowser ? [] : blockers(steps, activeLinks);
  ui.unlinked.replaceChildren(
    ...blocking.map((target) =>
      el(
        "li",
        { className: "error" },
        `Cannot be replayed: ${describeTarget(target, steps)} = ${shorten(target.value)}. ${target.message} The script stops before it sends anything. ${blockerAdvice([target])}`
      )
    ),
    ...(isBrowser ? [] : hardCoded(unlinked, steps, activeLinks))
      .filter(({ key }) => !newInEachRun.has(key))
      .map((target) =>
        el(
          "li",
          { className: "error" },
          `Stays hard-coded: ${describeTarget(target, steps)} = ${shorten(target.value)}. No earlier recorded response returned it, so a replay reuses the old record.`
        )
      )
  );

  const refusals =
    language === "refusals" ? refusalTest(recording, options) : null;
  const apiScript = () =>
    refusals === null
      ? generated(language, steps, activeLinks, options)
      : { ...refusals, note: cookieNote(steps) };
  const script = isBrowser
    ? browserTest(recording, {
        ...options,
        isVisual: ui.visual.checked,
        accessibility: ui.accessibility.checked ? {} : undefined,
      })
    : apiScript();
  const { run } = script;
  renderRefusals(refusals);
  ui.note.textContent = script.note;
  ui.outputNote.textContent =
    run === null ? "" : (OUTPUT_NOTES.get(language) ?? "");
  // the outputs that check fields
  ui.skipFieldsRow.hidden = !["playwright", "browser"].includes(language);
  ui.visualRow.hidden = !isBrowser;
  ui.accessibilityRow.hidden = !isBrowser;
  ui.output.value = script.text;
  ui.run.replaceChildren(
    ...(run === null ? [] : [`${run.intro} `, el("code", {}, run.command)])
  );
};

const copyOutput = (): void => {
  // execCommand works in DevTools panels, where navigator.clipboard is often blocked.
  ui.output.select();
  ui.copied.textContent = document.execCommand("copy")
    ? "Copied."
    : "Copy failed: select the text and press Ctrl/Cmd+C.";
};

ui.toggle.addEventListener("click", () =>
  state.isRecording ? stopRecording() : startRecording()
);
ui.clear.addEventListener("click", clearRecording);
ui.save.addEventListener("click", saveRecording);
ui.exportMocks.addEventListener("click", () =>
  setState({ saved: exportMocks(currentRecording()) })
);
ui.exportOpenApi.addEventListener("click", () =>
  setState({ saved: exportOpenApi(currentRecording()) })
);
ui.exportPostman.addEventListener("click", () =>
  setState({ saved: exportPostman(currentRecording()) })
);
ui.saveValues.addEventListener("click", () =>
  setState({ saved: saveValues(currentRecording()) })
);
ui.reloadRecord.addEventListener("click", () =>
  reloadAndRecord(startRecording)
);
ui.open.addEventListener("click", () => ui.file.click());
ui.file.addEventListener("change", openRecording);
ui.copy.addEventListener("click", copyOutput);
ui.origins.addEventListener("input", render);
ui.redact.addEventListener("change", render);
ui.visual.addEventListener("change", render);
ui.accessibility.addEventListener("change", render);
for (const box of [
  ui.skipFields,
  ui.openCalls,
  ...Object.values(ui.statuses),
]) {
  box.addEventListener("input", render);
}
for (const { id } of KINDS) {
  ui.statuses[id].placeholder = DEFAULT_STATUSES[id].join(", ");
}
for (const radio of document.querySelectorAll('input[name="language"]')) {
  radio.addEventListener("change", render);
}

// Prefill the origin filter with the inspected page's origin.
chrome.devtools.inspectedWindow.eval<unknown>(
  "location.origin",
  (...[origin]) => {
    if (
      typeof origin === "string" &&
      origin.startsWith("http") &&
      ui.origins.value === ""
    ) {
      ui.origins.value = origin;
    }
    render();
  }
);
render();

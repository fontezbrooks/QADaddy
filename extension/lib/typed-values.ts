// Pure: the values of a recording that a person typed, with every place that is sent each of them. The panel offers them with a tick box,
// and a script puts an ending that is new in each run behind a ticked one: see endings.ts.
// With recorded clicks a value is offered when it was typed before the call. Without them, or when something happened in an embedded
// frame, it is a guess: a plain text that no earlier answer held. A value that stands where no ending can be put is never offered,
// because a test fails when only half of its values change.

import { typedSecrets, withVariables } from "./actions.ts";
import { SECRET_FIELD, buildPlan } from "./codegen.ts";
import { expected, isIdLike } from "./correlate.ts";
import { finderOf } from "./endings.ts";
import { CLOCK_SLACK_MS, startedAt } from "./har.ts";
import { isAnswerSecretName } from "./redact-text.ts";
import { isIdName } from "./refusal-steps.ts";
import {
  answerNames,
  answerValues,
  isFixed,
  isInBody,
  isNoName,
  isProgramText,
  lastKey,
  plain,
  requestNames,
  sentTexts,
  signInTest,
} from "./typed-texts.ts";
import type { Offer, SentText } from "./typed-texts.ts";
import type {
  Entry,
  Link,
  RecordedAction,
  Step,
  TypedPlace,
  TypedValue,
} from "./types.ts";

/** What is read of a chain, see chainOf() in recording.ts. */
interface Chain {
  kept: Entry[];
  steps: Step[];
  activeLinks: Link[];
}

// ---------- what the clicks say ----------

const timeOf = ({ at }: RecordedAction): number => Date.parse(at);
/** True when the clicks do not say what was typed: there are none, or some of it was done in an embedded frame. */
export const isGuess = (actions: RecordedAction[]): boolean =>
  actions.every(({ kind }) => kind === "open") ||
  actions.some(({ kind }) => kind === "frame");

// What was chosen: an option of a list, or an element with that text.
const chosenTexts = (action: RecordedAction): unknown[] => {
  if (action.kind === "select") {
    return [action.value, action.values].flat();
  }
  return ["click", "check", "uncheck"].includes(action.kind) &&
    action.kind !== "open"
    ? [action.element.name]
    : [];
};

interface Typing {
  isTyped: (value: string) => boolean;
  /** When the value was typed for the first time, or undefined when it was not before the step. */
  typedAt: (value: string, step: number) => number | undefined;
  /** True when it was chosen from a list, after the time `since`. */
  isChosen: (value: string, step: number, since: number) => boolean;
  sentAt: (step: number) => number;
  texts: string[];
}
const typingOf = (named: RecordedAction[], kept: Entry[]): Typing => {
  const typed = named.flatMap((action) =>
    action.kind === "fill" &&
    action.secret === undefined &&
    action.value?.trim()
      ? [{ text: action.value.trim(), time: timeOf(action) }]
      : []
  );
  const typedOnes = typed.map(({ text, time }) => ({
    bare: plain(text),
    time,
  }));
  const bares = new Set(typedOnes.map(({ bare }) => bare));
  const chosen = named.flatMap((action) =>
    chosenTexts(action).flatMap((text) =>
      typeof text === "string"
        ? [{ bare: plain(text), time: timeOf(action) }]
        : []
    )
  );
  const sentAt = (step: number): number =>
    startedAt(expected(kept[step], "an entry for each step")) + CLOCK_SLACK_MS;
  return {
    texts: typed.map(({ text }) => text),
    sentAt,
    isTyped: (value) => bares.has(plain(value)),
    typedAt: (value, step) => {
      const own = plain(value);
      return typedOnes.find(
        ({ bare, time }) => bare === own && time <= sentAt(step)
      )?.time;
    },
    isChosen: (value, step, since) => {
      const own = plain(value);
      return chosen.some(
        ({ bare, time }) =>
          bare === own && time >= since && time <= sentAt(step)
      );
    },
  };
};

// ---------- which values are offered ----------

/** Says of a value whether it is a secret, or a part of a sign-in. */
const privateTest = (
  actions: RecordedAction[],
  named: RecordedAction[],
  texts: SentText[],
  { steps, activeLinks }: Chain
): ((value: string) => boolean) => {
  const secrets = new Set([
    ...buildPlan(steps, activeLinks, true).secrets.map(({ value }) => value),
    ...typedSecrets(actions, named),
    ...texts
      .filter(({ keys }) => keys.some(isAnswerSecretName))
      .map(({ text }) => text),
  ]);
  const accounts = new Set(
    texts.filter(signInTest(texts, steps)).map(({ bare }) => bare)
  );
  const finders = [...secrets].map(finderOf);
  return (value) =>
    secrets.has(value) ||
    accounts.has(plain(value)) ||
    finders.some((isIn) => isIn(value, "word"));
};

/** True when the site or an earlier request had a field with this name, so that it is there whatever was typed. */
const isKnownName = (
  value: string,
  first: number,
  texts: SentText[],
  steps: Step[]
): boolean =>
  steps
    .slice(0, first)
    .some(
      (step) => requestNames(step).has(value) || answerNames(step).has(value)
    ) || texts.some((sent) => sent.text === value && lastKey(sent) === value);

const offersOf = (
  actions: RecordedAction[],
  texts: SentText[],
  chain: Chain
): Offer[] => {
  const { kept, steps, activeLinks } = chain;
  const named = withVariables(actions, steps, activeLinks);
  const isPrivate = privateTest(actions, named, texts, chain);
  const typing = typingOf(named, kept);
  const isByGuess = isGuess(actions);
  const bodies = texts.filter(isInBody);
  const whole = bodies.filter(({ holds }) => holds === "word");

  const isPlainText = (value: string, own: SentText[], first: number) =>
    isByGuess &&
    !isIdLike(value) &&
    !own.every(isProgramText) &&
    !steps.slice(0, first).some((step) => answerValues(step).has(value));

  const candidates = [
    ...new Set([...whole.map(({ text }) => text), ...typing.texts]),
  ].filter((value) => isByGuess || typing.isTyped(value));

  return candidates.flatMap((value): Offer[] => {
    const own = whole.filter(({ text }) => text === value);
    const isIn = finderOf(value);
    const first = bodies.find(
      ({ text, holds }) => text === value || isIn(text, holds)
    )?.place.toStep;
    const isId = own.length > 0 && own.every((sent) => isIdName(lastKey(sent)));
    if (first === undefined || isNoName(value) || isId || isPrivate(value)) {
      return [];
    }
    const typedAt = typing.typedAt(value, first);
    if (
      typing.isChosen(value, first, typedAt ?? 0) ||
      (typedAt === undefined && !isPlainText(value, own, first))
    ) {
      return [];
    }
    const isKnown = isKnownName(value, first, bodies, steps);
    const since =
      typedAt === undefined
        ? 0
        : steps.findIndex((_, index) => typing.sentAt(index) >= typedAt);
    const offer = { value, first, since, isKnown };
    return isFixed(offer, chain) ? [] : [offer];
  });
};

// Without clicks a search for a name looks typed too: "name eq 'Boardroom'". The name in it gets the ending, not the whole text.
// A longer name with a page of its own, "/rooms/board-room-north", is not such a text.
const withoutSearches = (offers: Offer[], texts: SentText[]): Offer[] => {
  const pages = new Set(
    texts.flatMap(({ place, bare }) => (place.where === "path" ? [bare] : []))
  );
  const finders = offers.map(({ value }) => ({ value, isIn: finderOf(value) }));
  return offers.filter(
    ({ value }) =>
      pages.has(plain(value)) ||
      !finders.some((one) => one.value !== value && one.isIn(value, "word"))
  );
};

// ---------- where each one is sent ----------

// A word that the site was sent before anybody typed it is not the typed one: the "rooms" of "/rooms", or of "?view=rooms".
const isOlder = (
  { place, keys, text }: SentText,
  { first, since }: Offer,
  texts: SentText[]
): boolean =>
  texts.some(
    (other) =>
      other.text === text &&
      other.place.where === place.where &&
      (place.where === "path"
        ? other.place.toStep <= first
        : other.place.toStep < since && other.keys.join(",") === keys.join(","))
  );

/**
 * The values of a recording that can get an ending, in the order in which they are sent, with all their places. `uniqueValues` are the
 * ticked ones: only what is offered can be ticked, so a wrong one in a file does nothing.
 */
export const findTypedValues = (
  {
    actions,
    uniqueValues,
  }: { actions: RecordedAction[]; uniqueValues: string[] },
  chain: Chain
): TypedValue[] => {
  const { steps } = chain;
  const texts = sentTexts(chain);
  const isSignIn = signInTest(texts, steps);
  const all = offersOf(actions, texts, chain);
  const offers = isGuess(actions) ? withoutSearches(all, texts) : all;
  const offered = new Set(offers.map(({ value }) => value));

  const open = texts.filter(
    (sent) =>
      !sent.keys.some((key) => SECRET_FIELD.test(key)) && !isSignIn(sent)
  );

  const placesOf = (offer: Offer): TypedPlace[] => {
    const { value } = offer;
    const own = plain(value);
    const isIn = finderOf(value);
    const placeIn = ({ place, text, bare, holds }: SentText): TypedPlace[] => {
      // Also the name in the address of its page: the site made "board-room" of "Board room".
      const isWhole =
        text === value ||
        (place.where === "path" && bare === own && !offered.has(text));
      if (isWhole) {
        return [place];
      }
      return isIn(text, holds) && !offered.has(text)
        ? [{ ...place, inside: holds }]
        : [];
    };
    return open.flatMap((sent) =>
      sent.place.toStep < offer.since
        ? []
        : placeIn(sent).filter(() => !isOlder(sent, offer, texts))
    );
  };

  return offers.flatMap((offer): TypedValue[] => {
    const { value, first, isKnown } = offer;
    const places = placesOf(offer);
    const isFieldName =
      !isKnown &&
      steps.slice(first).some((step) => answerNames(step).has(value));
    return places.some((place) => isInBody({ place }))
      ? [{ value, isTicked: uniqueValues.includes(value), isFieldName, places }]
      : [];
  });
};

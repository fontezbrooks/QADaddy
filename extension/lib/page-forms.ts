// Pure: what finds each form of a page load at run time, from the recording. A later step that sends a field of a form of the page
// (a hidden token) is linked to that form by its place; the site can add a form before it, so the script also gets the address the
// form posted to and the names of the fields that the step sent and the form had. See pageInputs() in page-inputs.ts for the choice.

import { expected, formFields } from "./correlate.ts";
import { addressOf, pageForms } from "./page-inputs.ts";
import type { PageForm } from "./page-inputs.ts";
import type { FormFinder, FoundForms, Link, Step } from "./types.ts";

/** The path and query of an address, or its path alone when the secrets are left out: a query value may be one. */
const pageOf = (url: string, redact: boolean): string => {
  const { pathname, search } = new URL(url);
  return redact ? pathname : `${pathname}${search}`;
};

// The finder of `form` at `place`: its address, and the names of the fields of `sender` that it has.
const finderOf = (
  form: PageForm,
  place: number,
  page: string,
  sender: Step
): FormFinder => {
  const sent = (formFields(sender)?.fields ?? [])
    .map(({ name }) => name)
    .filter((name) => Object.hasOwn(form.inputs, name));
  return {
    place,
    action: addressOf(form.action, page),
    names: [...new Set(sent)],
  };
};

/**
 * The finders of the forms of the page load `index` that the steps of `links` read, in the order of the page, with the recorded path and
 * query of the page. With `redact`, the query of the page is left out, so that no value of it is in a script without its secrets.
 * Undefined for a step that is no page load, or when no later step reads one of its forms.
 */
export const foundForms = (
  steps: Step[],
  links: Link[],
  index: number,
  redact = false
): FoundForms | undefined => {
  const step = steps[index];
  if (step?.isPageLoad !== true) {
    return undefined;
  }
  const page = pageOf(step.url, redact);
  const forms = pageForms(step.responseBody);
  const finders = new Map<number, FormFinder>();
  for (const { fromStep, fromPath, toStep } of links) {
    // A link from a page load starts at [place, name]. The inputs before the first form are no form: nothing is added before them.
    const place = Number(fromPath[0]);
    if (fromStep === index && place > 0 && !finders.has(place)) {
      finders.set(
        place,
        finderOf(
          expected(forms[place], "the form of a link"),
          place,
          page,
          expected(steps[toStep], "the step of a link")
        )
      );
    }
  }
  return finders.size === 0
    ? undefined
    : {
        page,
        forms: [...finders.values()].toSorted((a, b) => a.place - b.place),
      };
};

/** foundForms() as a part of a planned step: `forms` when there are finders, else nothing. */
export const formsOf = (
  steps: Step[],
  links: Link[],
  index: number,
  redact: boolean
): { forms?: FoundForms } => {
  const forms = foundForms(steps, links, index, redact);
  return forms === undefined ? {} : { forms };
};

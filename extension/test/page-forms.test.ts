// A script finds the form of a page load that a later step sends from by its address, else by the names of the fields that the
// recorded POST sent, and only then by its place on the page: a form that the site adds before the sign-in form is passed over. What
// finds each form comes from the recording. The helpers that each output runs are in page-forms-helpers.e2e.test.ts. All values are
// made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import { correlate } from "../lib/correlate.ts";
import { toSteps } from "../lib/har.ts";
import { foundForms } from "../lib/page-forms.ts";
import {
  addressOf,
  foundInputs,
  pageForms,
  pageInputs,
} from "../lib/page-inputs.ts";
import type { Step } from "../lib/types.ts";
import { formRecording } from "./form-sign-in-shared.ts";
import { harEntry } from "./helpers.ts";
import { FORM_CASES } from "./page-forms-shared.ts";

for (const { title, html, found, token } of FORM_CASES) {
  test(title, () => {
    const [{ place } = { place: 0 }] = found.forms;

    const inputs = foundInputs(html, found);

    assert.equal(inputs[place]?.form_token, token);
  });
}

test("only the recorded place of a finder changes: the other forms and the inputs outside any form stay where they are", () => {
  const html = `<input name="q" value="outside"><form action="/news"><input name="t" value="news"></form><form action="/login"><input name="t" value="sign-in"><input name="password"></form>`;
  const found = {
    page: "/login",
    forms: [{ place: 1, action: "/login", names: ["t", "password"] }],
  };

  const inputs = foundInputs(html, found);

  assert.deepEqual(inputs, [
    { q: "outside" },
    { t: "sign-in", password: "" },
    { t: "sign-in", password: "" },
  ]);
});

test("with no finders, the forms are read by their place as before", () => {
  const html = `<form action="/news"><input name="t" value="news"></form><form action="/login"><input name="t" value="sign-in"></form>`;

  assert.deepEqual(
    foundInputs(html, { page: "/login", forms: [] }),
    pageInputs(html)
  );
  assert.deepEqual(pageInputs(html), [{}, { t: "news" }, { t: "sign-in" }]);
});

test("each form of a page keeps the action written in its tag, the inputs before the first form none", () => {
  const html = `<input name="q"><FORM method="post" ACTION='/a?x=1&amp;y=2'><input name="t"></form><form\naction=/b><input name="u"></form><form><input name="v"></form>`;

  const forms = pageForms(html);

  assert.deepEqual(
    forms.map(({ action }) => action),
    [undefined, "/a?x=1&y=2", "/b", undefined]
  );
  assert.deepEqual(
    forms.map(({ inputs }) => inputs),
    pageInputs(html)
  );
});

const ADDRESSES: [action: string | undefined, page: string, address: string][] =
  [
    [undefined, "/login?next=%2F", "/login?next=%2F"],
    ["", "/login", "/login"],
    ["  \t\n", "/login", "/login"],
    ["#top", "/login?x=1", "/login?x=1"],
    ["/submit", "/login", "/submit"],
    ["/submit?a=1#b", "/login", "/submit?a=1"],
    ["https://site.test/submit", "/login", "/submit"],
    ["HTTPS://site.test", "/login", "/"],
    ["https://site.test?x=1", "/login", "/?x=1"],
    ["//site.test/s", "/login", "/s"],
    ["submit", "/account/login?x=1", "/account/submit"],
    ["../submit", "/account/login", "/account/../submit"],
    ["?step=2", "/account/login?x=1", "/account/login?step=2"],
    ["mailto:team@site.test", "/login", "mailto:team@site.test"],
  ];

for (const [action, page, address] of ADDRESSES) {
  test(`the address of a form with the action ${JSON.stringify(action)} on the page ${page} is ${address}`, () => {
    assert.equal(addressOf(action, page), address);
  });
}

// ---------- what finds a form, from the recording ----------

const chainOf = (steps: Step[]) => ({ steps, links: correlate(steps).links });

test("the token of the form sign-in is found by the address of its form, /login, and the names its POST sent", () => {
  const { steps, links } = chainOf(toSteps(formRecording()));

  assert.deepEqual(foundForms(steps, links, 0), {
    page: "/login",
    forms: [
      {
        place: 2,
        action: "/login",
        names: ["form_token", "email", "password"],
      },
    ],
  });
});

test("a step that is no page load, or a page load that no later step reads, has no finders", () => {
  const { steps, links } = chainOf(toSteps(formRecording()));

  assert.equal(foundForms(steps, links, 1), undefined);
  assert.equal(foundForms(steps, links, 2), undefined);
  assert.equal(foundForms(steps, [], 0), undefined);
});

const SITE = "https://forms.test";
const TOKEN = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
const OTHER = "f0e1d2c3-b4a5-4968-8776-655443322110";

/** A page load of `page` with `html`, and a form POST of `body` to /session. */
const pageAndPost = (html: string, body: string, page = "/sign-in?x=1") =>
  toSteps([
    harEntry({
      url: `${SITE}${page}`,
      resourceType: "document",
      response: html,
      mimeType: "text/html",
    }),
    harEntry({
      method: "POST",
      url: `${SITE}/session`,
      resourceType: "document",
      type: "application/x-www-form-urlencoded",
      body,
      status: 303,
      second: 1,
      responseHeaders: { Location: "/" },
      mimeType: "x-unknown",
      text: "",
    }),
  ]);

test("a recorded form without an action is found by the address of its own page, and only the names it has count", () => {
  const { steps, links } = chainOf(
    pageAndPost(
      `<form><input type="hidden" name="t" value="${TOKEN}"><input name="password"></form>`,
      `t=${TOKEN}&password=made-up-pass-1&remember=on`
    )
  );

  assert.deepEqual(foundForms(steps, links, 0), {
    page: "/sign-in?x=1",
    forms: [{ place: 1, action: "/sign-in?x=1", names: ["t", "password"] }],
  });
});

test("two forms of a page that a later step reads each get a finder, in the order of the page; an input outside any form gets none", () => {
  const { steps, links } = chainOf(
    pageAndPost(
      `<input name="o" value="${OTHER}0"><form action="session"><input name="a" value="${TOKEN}"></form><form action="/x"><input name="b" value="${OTHER}"></form>`,
      `b=${OTHER}&a=${TOKEN}&o=${OTHER}0&password=made-up-pass-1`
    )
  );

  assert.deepEqual(foundForms(steps, links, 0), {
    page: "/sign-in?x=1",
    forms: [
      { place: 1, action: "/session", names: ["a"] },
      { place: 2, action: "/x", names: ["b"] },
    ],
  });
});

/** A step of `url`, GET with an answer of {}, changed by `more`. */
const stepOf = (url: string, more: Partial<Step>): Step => ({
  method: "GET",
  url,
  headers: [],
  body: null,
  status: 200,
  responseBody: "{}",
  bodyLost: false,
  setCookies: [],
  leftOut: null,
  ...more,
});

test("a token of a form that a later call sends in no form is found by the address of the form alone", () => {
  const steps = [
    stepOf(`${SITE}/sign-in?x=1`, {
      isPageLoad: true,
      responseBody: `<form action="/session"><input name="t" value="${TOKEN}"></form>`,
    }),
    stepOf(`${SITE}/api/session`, {
      method: "POST",
      headers: [{ name: "X-Token", value: TOKEN }],
    }),
  ];
  const { links } = chainOf(steps);

  assert.deepEqual(foundForms(steps, links, 0), {
    page: "/sign-in?x=1",
    forms: [{ place: 1, action: "/session", names: [] }],
  });
});

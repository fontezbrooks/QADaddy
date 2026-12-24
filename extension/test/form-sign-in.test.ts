// A sign-in form that the browser sends with a full page load: its POST is kept when it sends a password, with the cookie it set, and
// so is the page load before it when the form sent a value from that page's HTML. Every other page load stays out. The replay of each
// output is in form-sign-in.e2e.test.ts. All values are made up.

import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";

import ts from "typescript";

import { ANSWERS_TO, forPageLoads } from "../lib/browser-helpers.ts";
import { correlate, expected } from "../lib/correlate.ts";
import { entryToStep, selectEntries, toSteps } from "../lib/har.ts";
import { pageInputs } from "../lib/page-inputs.ts";
import { HELPERS, SECOND_HELPERS, withPages } from "../lib/refusal-helpers.ts";
import { findSignIn } from "../lib/sign-in.ts";
import type { Entry } from "../lib/types.ts";
import { takeEarlierCalls, takeRequest } from "../panel-network.ts";
import type { Finished } from "../panel-network.ts";
import {
  at as atSecond,
  click,
  fill,
  open,
  password,
  textOf,
} from "./browser-recordings.ts";
import {
  SESSION,
  SITE,
  TOKEN,
  formPage,
  formRecording,
} from "./form-sign-in-shared.ts";
import { fromChrome, harEntry } from "./helpers.ts";

const said = (entries: Entry[]): string[] =>
  entries.map(({ request }) => `${request.method} ${request.url}`);

test("the form POST that sends a password is kept with the page load it took its token from, and the page it led to is not", () => {
  assert.deepEqual(said(selectEntries(formRecording())), [
    `GET ${SITE}/login`,
    `POST ${SITE}/login`,
    `GET ${SITE}/api/rooms`,
  ]);
});

test("both kept page loads are steps marked as page loads; the API call is not", () => {
  const steps = toSteps(formRecording());
  assert.deepEqual(
    steps.map(({ isPageLoad }) => isPageLoad === true),
    [true, true, false]
  );
});

test("the form POST keeps the cookie it set, and its redirect is no lost answer", () => {
  const [, post] = toSteps(formRecording());
  assert.deepEqual(post?.setCookies, ["sid"]);
  assert.equal(post?.bodyLost, false);
  assert.equal(post?.status, 303);
});

test("of two page loads of the address before the form, the last one is kept, in whatever order Chrome handed them over", () => {
  const [page, post] = formRecording();
  const older = harEntry({
    url: `${SITE}/login`,
    resourceType: "document",
    response: formPage(
      `<input type="hidden" name="form_token" value="older-made-up-token-1">`
    ),
    mimeType: "text/html",
    second: -5,
  });
  const kept = selectEntries(
    [page, older, post].flatMap((entry) => entry ?? [])
  );
  assert.deepEqual(said(kept), [`GET ${SITE}/login`, `POST ${SITE}/login`]);
  assert.match(kept[0]?.response?.content?.text ?? "", new RegExp(TOKEN, "u"));
});

test("without a token from the page, only the form POST is kept", () => {
  assert.deepEqual(said(selectEntries(formRecording({ token: false }))), [
    `POST ${SITE}/login`,
    `GET ${SITE}/api/rooms`,
  ]);
});

test("the token the form sends is linked to the hidden field of its own form on the page load, by its name", () => {
  const steps = toSteps(formRecording());
  const { links } = correlate(steps);
  const token = links.find(({ value }) => value === TOKEN);
  assert.equal(token?.fromStep, 0);
  assert.deepEqual(token?.fromPath, [2, "form_token"]);
  assert.equal(token?.toStep, 1);
  assert.equal(token?.where, "form");
});

test("the finder names the form POST as the sign-in, by its password", () => {
  const steps = toSteps(formRecording());
  assert.deepEqual(findSignIn(steps, correlate(steps).links), {
    index: 1,
    rule: "password",
  });
});

test("a refused form POST (401) is still kept, so the outputs can say it was refused", () => {
  assert.deepEqual(said(selectEntries(formRecording({ status: 401 }))), [
    `GET ${SITE}/login`,
    `POST ${SITE}/login`,
    `GET ${SITE}/api/rooms`,
  ]);
});

/** A search form that reloads the page: it sends a token of its page, and no password. */
const searchForm = (): Entry[] => [
  harEntry({
    url: `${SITE}/search`,
    resourceType: "document",
    response: formPage(
      `<input type="hidden" name="form_token" value="${TOKEN}">`
    ),
    mimeType: "text/html",
  }),
  harEntry({
    method: "POST",
    url: `${SITE}/search`,
    resourceType: "document",
    type: "application/x-www-form-urlencoded",
    body: `form_token=${TOKEN}&q=chairs`,
    second: 1,
  }),
];

test("a page load POST with no password field stays out, and so does the page before it", () => {
  assert.deepEqual(selectEntries(searchForm()), []);
});

test("a page load GET whose address holds a password field is no form POST, and stays out", () => {
  const entry = harEntry({
    url: `${SITE}/login?password=made-up-pass-2`,
    resourceType: "document",
    mimeType: "text/html",
  });
  assert.deepEqual(selectEntries([entry]), []);
});

test("a recording with page loads and no form POST gives the same steps as without its page loads", () => {
  const [page, , landing, rooms] = formRecording();
  const withPageLoads = toSteps(
    [page, landing, rooms].filter((entry) => entry !== undefined)
  );
  const without = toSteps([rooms].filter((entry) => entry !== undefined));
  assert.deepEqual(withPageLoads, without);
  assert.equal("isPageLoad" in (without[0] ?? {}), false);
});

test("the address filter applies to the form POST and its page load too", () => {
  const entries = formRecording({ site: "https://other.test" });
  assert.deepEqual(selectEntries(entries, [SITE]), []);
});

test("a form POST of a multipart body with a password is kept as well", () => {
  const boundary = "made-up-boundary";
  const body = `--${boundary}\r\nContent-Disposition: form-data; name="password"\r\n\r\nmade-up-pass-3\r\n--${boundary}--\r\n`;
  const entry = harEntry({
    method: "POST",
    url: `${SITE}/login`,
    resourceType: "document",
    type: `multipart/form-data; boundary=${boundary}`,
    body,
  });
  assert.equal(selectEntries([entry]).length, 1);
});

test("the inputs of a page are read by name, with quotes of either kind and the usual entities", () => {
  const html = `<form><INPUT type=hidden name=plain value=a1b2c3d4e5f6><input name='single' value='x&amp;y'><input value="&quot;q&quot; &lt;&gt; &#39;s&#x27;" name="both"><input name="empty"><input name="plain" value="second"></form>`;
  assert.deepEqual(pageInputs(html), [
    {},
    {
      plain: "a1b2c3d4e5f6",
      single: "x&y",
      both: `"q" <> 's'`,
      empty: "",
    },
  ]);
});

test("each form of a page keeps its own inputs, also of a name that another form has, after the inputs outside any form", () => {
  const html = `<input name="q" value="outside"><FORM action="/register"><input name="form_token" value="made-up-r"></form><p>Or</p><form action="/login"><input name="form_token" value="made-up-s"><input name="email"></form><formation><input name="later" value="x">`;
  assert.deepEqual(pageInputs(html), [
    { q: "outside" },
    { form_token: "made-up-r" },
    { form_token: "made-up-s", email: "", later: "x" },
  ]);
});

test("an input named __proto__ is an ordinary field, and nothing else changes", () => {
  const [inputs = {}] = pageInputs(
    `<input name="__proto__" value="made-up-1">`
  );
  assert.equal(
    Object.getOwnPropertyDescriptor(inputs, "__proto__")?.value,
    "made-up-1"
  );
  assert.equal(Object.getPrototypeOf(inputs), Object.prototype);
});

test("a page with no inputs, or no text at all, has none", () => {
  assert.deepEqual(pageInputs("<p>Hello</p>"), [{}]);
  assert.deepEqual(pageInputs(null), [{}]);
});

test("an entity past the last character, or of half of one, stays as it is written", () => {
  assert.deepEqual(
    pageInputs(
      `<input name="t" value="a&#99999999;b&#x41;&#55296;&#xDFFF;&#128512;">`
    ),
    [{ t: "a&#99999999;bA&#55296;&#xDFFF;\u{1F600}" }]
  );
});

test("a step that is no page load reads its answer as before, even when it is HTML with an input", () => {
  const entry = harEntry({
    url: `${SITE}/api/fragment`,
    response: `<input name="form_token" value="${TOKEN}">`,
  });
  const step = entryToStep(entry);
  assert.equal(step.isPageLoad, undefined);
  assert.deepEqual(correlate([step]).links, []);
});

// ---------- the panel ----------

// The panel reads page loads in a queue: what it keeps is there once the promises of their answers have settled.
const settled = (): Promise<void> => setImmediate();
const byStart = (entries: Entry[]): Entry[] =>
  entries.toSorted(
    (a, b) =>
      Date.parse(a.startedDateTime ?? "") - Date.parse(b.startedDateTime ?? "")
  );
/** What the panel keeps of `entries`, each handed to it as Chrome hands a finished call, in the order they were sent. */
const panelKept = async (
  entries: (Entry | undefined)[],
  hand: (entry: Entry) => Finished = fromChrome
): Promise<Entry[]> => {
  const kept: Entry[] = [];
  for (const entry of entries) {
    if (entry !== undefined) {
      takeRequest(hand(entry), (one) => kept.push(one));
    }
  }
  await settled();
  return byStart(kept);
};
/** A page of the address in a frame of the sign-in page: a page load too, with nothing that the form sends. */
const framePage = (): Entry =>
  harEntry({
    url: `${SITE}/frames/help`,
    resourceType: "document",
    mimeType: "text/html",
    response: "<p>Help</p>",
  });

test("the panel keeps the last page load of the address with the form POST, and no other page load", async () => {
  const [page, post, landing, rooms] = formRecording();
  const older = harEntry({
    url: `${SITE}/about`,
    resourceType: "document",
    mimeType: "text/html",
    response: "<p>About</p>",
  });
  const kept = await panelKept([older, page, post, landing, rooms]);
  assert.deepEqual(said(kept), [
    `GET ${SITE}/login`,
    `POST ${SITE}/login`,
    `GET ${SITE}/api/rooms`,
  ]);
  assert.match(kept[0]?.response?.content?.text ?? "", /form_token/u);
  assert.equal(
    kept[1]?.response?.headers?.find(({ name }) => name === "Set-Cookie")
      ?.value,
    `sid=${SESSION}; Path=/; HttpOnly; SameSite=Lax`
  );
});

test("a page of the address that loads in a frame after the sign-in page does not take its place", async () => {
  const [page, post] = formRecording();
  const entries = [page, framePage(), post].flatMap((one) => one ?? []);
  const kept = await panelKept(entries);
  assert.deepEqual(said(selectEntries(entries)), [
    `GET ${SITE}/login`,
    `POST ${SITE}/login`,
  ]);
  assert.deepEqual(said(kept), [`GET ${SITE}/login`, `POST ${SITE}/login`]);
});

test("a form POST whose answer the panel gets before that of its page still comes with that page", async () => {
  const [page, post] = formRecording();
  const waiting: (() => void)[] = [];
  const late = (entry: Entry): Finished => {
    const finished = fromChrome(entry);
    return {
      ...finished,
      getContent: (give) => {
        waiting.push(() => finished.getContent(give));
      },
    };
  };
  const kept: Entry[] = [];
  for (const entry of [page, post].flatMap((one) => one ?? [])) {
    takeRequest(late(entry), (one) => kept.push(one));
  }
  for (const answer of waiting.toReversed()) {
    answer();
  }
  await settled();
  assert.deepEqual(said(kept), [`GET ${SITE}/login`, `POST ${SITE}/login`]);
});

/** What the panel keeps of the calls from before Start that Chrome's log has. */
const earlierKept = async (entries: Entry[]): Promise<Entry[]> => {
  const log = {
    pages: [{ id: "page_1" }],
    entries: entries.map((entry) => ({ ...entry, pageref: "page_1" })),
  };
  const kept: Entry[] = [];
  const chrome = {
    devtools: {
      network: { getHAR: (give: (log: unknown) => void) => give(log) },
    },
  };
  Object.assign(globalThis, { chrome });
  try {
    takeEarlierCalls(Date.UTC(2027, 0, 1), (one) => kept.push(one));
  } finally {
    Reflect.deleteProperty(globalThis, "chrome");
  }
  await settled();
  return byStart(kept);
};

test("the calls from before Start that Chrome's log has go the same way", async () => {
  const [page, post] = formRecording();
  assert.deepEqual(
    said(await earlierKept([page, post].flatMap((one) => one ?? []))),
    [`GET ${SITE}/login`, `POST ${SITE}/login`]
  );
});

test("the panel keeps no form POST without a password, nor the page before it, from before Start or after", async () => {
  assert.deepEqual(said(await panelKept(searchForm())), []);
  assert.deepEqual(said(await earlierKept(searchForm())), []);
});

// ---------- the refusal test ----------

test("each change of the refusal test's helpers for a page load still finds the line it changes", () => {
  const helpers = [...HELPERS, ...SECOND_HELPERS];
  const changed = withPages(helpers).filter((line, at) => line !== helpers[at]);
  assert.equal(changed.length, 3);
  assert.ok(changed.some((line) => line.includes("isPage?: true")));
  assert.ok(
    changed.some((line) =>
      line.includes("inputsOf(await response.text(), call.forms)")
    )
  );
});

// ---------- the clicks test ----------

const SIGNING_IN = [
  open(0, `${SITE}/login`),
  fill(0.2, "Email", "sam@example.com"),
  password(0.5),
  click(0.9, "Sign in"),
];
const formTest = (entries = formRecording()): string =>
  textOf(entries, SIGNING_IN, { redact: false });

test("the clicks test waits for the page load before the form and for the form's POST, each as a page load of its step with its status", () => {
  const text = formTest();

  assert.ok(
    text.includes(
      `  await answersTo(calls, [{ call: \`GET \${BASE_URL}/login\`, page: 1, status: 200 }], async () => {`
    ),
    text
  );
  assert.ok(
    text.includes(
      `  await answersTo(calls, [{ call: \`POST \${BASE_URL}/login\`, page: 2, status: 303 }], async () => {`
    ),
    text
  );
  assert.match(
    text,
    /Generated by QADaddy: repeats 3 recorded actions in a real browser and checks the 2 calls behind them\./u
  );
  assert.match(
    text,
    /Not checked: 1 of the 3 recorded calls\. 1 read that began late\./u
  );
  assert.doesNotMatch(text, /page loads?, which the browser does itself/u);
});

test("a page load's status is checked as soon as it comes, the 303 of the form too, in words that name the step and show no answer", () => {
  const text = formTest();

  assert.ok(
    text.includes(
      "    if (page !== undefined && calls.answers.get(request)!.status() !== status) throw new Error(wrongPage(page, status, call, calls.answers.get(request)!));"
    ),
    text
  );
  assert.ok(
    text.includes(
      "  const refused = page === 2 ? refusedSignIn(response) : '';"
    ),
    text
  );
  assert.ok(
    text.includes(
      `  return \`\${refused}Step \${page}, the page load \${call}, was answered \${response.status()}, not \${status} as recorded.\`;`
    ),
    text
  );
  assert.ok(
    text.includes(
      `The sign-in (step 2) was refused with \${response.status()}. The recorded password may have changed: set QADADDY_PASSWORD, or record again.`
    ),
    text
  );
  assert.doesNotMatch(
    text,
    /toBeLessThan\(400\)|expect\(response\.status\(\)/u
  );
  assert.doesNotMatch(text, /const \[response\] = await answersTo/u);
});

test("a form without a token of its page: the clicks test checks only its POST, as step 1", () => {
  const text = formTest(formRecording({ token: false }));

  assert.ok(
    text.includes(
      `[{ call: \`POST \${BASE_URL}/login\`, page: 1, status: 303 }]`
    ),
    text
  );
  assert.doesNotMatch(text, /`GET \$\{BASE_URL\}\/login`/u);
  assert.ok(
    text.includes(
      "  const refused = page === 1 ? refusedSignIn(response) : '';"
    ),
    text
  );
});

test("a click that waits for the form's POST and an API call checks the call after it, and has no step of its own for the page load", () => {
  const [page, post, landing, rooms] = formRecording();
  // at the time of the POST
  const soon = {
    ...expected(rooms, "the API call"),
    startedDateTime: atSecond(1),
  };
  const text = formTest(
    [page, post, landing, soon].filter((entry) => entry !== undefined)
  );

  assert.ok(
    text.includes(
      `const responses = await answersTo(calls, [{ call: \`POST \${BASE_URL}/login\`, page: 2, status: 303 }, \`GET \${BASE_URL}/api/rooms\`], async () => {`
    ),
    text
  );
  assert.match(text, /test\.step\("3\. GET \/api\/rooms"/u);
  assert.doesNotMatch(text, /test\.step\("2\. /u);
});

test("a clicks test with a page load watches the page loads too, matches a page load only to a page load, and leaves its answer out of the words of a failure", () => {
  const text = formTest();

  assert.ok(
    text.includes(
      "page.on('request', (request) => { if (['fetch', 'xhr', 'document'].includes(request.resourceType())) calls.sent.push(request); });"
    ),
    text
  );
  assert.match(
    text,
    /beside\?: number; page\?: number; status\?: number; like\?:/u
  );
  assert.ok(
    text.includes(
      "isCall(request, call) && (request.resourceType() === 'document') === (page !== undefined)"
    ),
    text
  );
  assert.ok(
    text.includes(
      `\`\${page === undefined ? '' : \`Step \${page}, the page load: \`}no answer to \${call}`
    ),
    text
  );
  assert.ok(
    text.includes(
      "await Promise.all(found.filter((request) => request.resourceType() !== 'document').map((request) => refusal("
    ),
    text
  );
});

test("each change of the clicks test's helpers for a page load still finds the line it changes", () => {
  const changed = forPageLoads(ANSWERS_TO).filter(
    (line, at) => line !== ANSWERS_TO[at]
  );
  assert.equal(changed.length, 8);
});

test("a clicks test without a page load keeps its helpers as they were: it watches only fetch and XHR", () => {
  const text = textOf(
    [
      harEntry({
        method: "POST",
        url: `${SITE}/api/sign-in`,
        body: { email: "sam@example.com", password: "made-up-pass-1" },
        response: { ok: true },
        second: 1,
      }),
    ],
    SIGNING_IN,
    { redact: false }
  );

  assert.ok(
    text.includes(
      "page.on('request', (request) => { if (['fetch', 'xhr'].includes(request.resourceType())) calls.sent.push(request); });"
    ),
    text
  );
  assert.doesNotMatch(text, /page\?: number|resourceType\(\) === 'document'/u);
  assert.ok(
    text.includes(
      "expect(response.status(), refusedSignIn(response) + await refusal(response)).toBe(200);"
    ),
    text
  );
});

// The names that stand in a script as code, not in a string or a comment. Fails when it is no TypeScript.
const codeOf = (script: string): string => {
  const { diagnostics = [] } = ts.transpileModule(script, {
    reportDiagnostics: true,
    compilerOptions: { target: ts.ScriptTarget.Latest },
  });
  assert.deepEqual(
    diagnostics.map(({ messageText }) => messageText),
    [],
    "the script can be read"
  );
  const names = (node: ts.Node): string[] => [
    ...(ts.isIdentifier(node) ? [node.text] : []),
    ...node.getChildren().flatMap(names),
  ];
  return names(
    ts.createSourceFile("clicks.spec.ts", script, ts.ScriptTarget.Latest, true)
  ).join(" ");
};

test("the address of a page load is never code in the clicks test, whatever the site puts in it", () => {
  const odd = `/log"in'\`\${leaked()}\\\u2028\u2029 */ leaked();`;
  const entries = formRecording().map((entry) => ({
    ...entry,
    request: {
      ...entry.request,
      url: entry.request.url.replace(`${SITE}/login`, `${SITE}${odd}`),
    },
  }));
  const text = textOf(
    entries,
    [open(0, `${SITE}${odd}`), ...SIGNING_IN.slice(1)],
    { redact: false }
  );

  assert.match(text, /page: 2, status: 303 \}/u);
  assert.doesNotMatch(codeOf(text), /leaked/u);
});

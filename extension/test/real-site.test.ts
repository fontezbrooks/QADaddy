// What real sites do that the demo does not: an API on another address than the page, calls that go
// through a service worker, tokens and ids in other alphabets, GraphQL. Pure: no server.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  cookieNote,
  generateBash,
  generateTypeScript,
} from "../lib/codegen.ts";
import { correlate, isIdLike } from "../lib/correlate.ts";
import {
  addEntry,
  entryToStep,
  hiddenOrigins,
  isApiEntry,
  parseOrigins,
  toSteps,
} from "../lib/har.ts";
import type { Entry, NamedValue, Step } from "../lib/types.ts";
import { itemAt, makeStep } from "./helpers.ts";

const APP = "https://app.example.com";
const API = "https://member-api.example.com";
const STATS = "https://stats.example.net";
const JSON_TYPE = { name: "content-type", value: "application/json" };
const bearer = (token: string): NamedValue => ({
  name: "authorization",
  value: `Bearer ${token}`,
});

interface EntryOptions {
  method?: string;
  headers?: NamedValue[];
  text?: string;
  body?: string;
  at?: number;
  time?: number;
  type?: string;
  viaWorker?: boolean;
  status?: number;
}

const entry = (
  url: string,
  {
    method = "GET",
    headers = [],
    text = "{}",
    body,
    at = 0,
    time = 10,
    type = "fetch",
    viaWorker = false,
    status = 200,
  }: EntryOptions = {}
): Entry => ({
  _resourceType: type,
  startedDateTime: new Date(
    Date.parse("2026-12-15T10:00:00.000Z") + at
  ).toISOString(),
  time,
  request: {
    method,
    url,
    headers,
    ...(body === undefined
      ? {}
      : { postData: { mimeType: "application/json", text: body } }),
  },
  response: {
    status,
    headers: [],
    content: { mimeType: "application/json", text },
    _fetchedViaServiceWorker: viaWorker,
  },
});

const generateBoth = (steps: Step[], options?: { redact?: boolean }) => {
  const { links } = correlate(steps);
  return {
    ts: generateTypeScript(steps, links, options),
    bash: generateBash(steps, links, options),
  };
};

// ---------- which calls are kept ----------

test("counts the calls that the addresses to keep hide, by address, the most calls first", () => {
  const entries = [
    entry(`${STATS}/collect`),
    entry(`${API}/me`),
    entry(`${API}/posts`),
    entry(`${APP}/config`),
    entry(`${API}/logo.png`, { type: "image" }),
  ];

  assert.deepEqual(hiddenOrigins(entries, [APP]), [
    { origin: API, count: 2 },
    { origin: STATS, count: 1 },
  ]);
  assert.deepEqual(hiddenOrigins(entries, []), [], "no filter hides nothing");
});

test("an address typed without its scheme is understood, as the address bar shows it", () => {
  const result = parseOrigins(
    "app.example.com/feed, localhost:3000 127.0.0.1:8080/x not-a-url"
  );

  assert.deepEqual(result, {
    origins: [APP, "http://localhost:3000", "http://127.0.0.1:8080"],
    invalid: ["not-a-url"],
  });
});

test("a fetch of a data:, blob: or extension URL is not an API call", () => {
  for (const url of [
    "data:application/json,{}",
    `blob:${APP}/3f2b8c1e`,
    "chrome-extension://abc/config.json",
  ]) {
    assert.equal(isApiEntry(entry(url)), false, url);
  }
});

// ---------- service worker ----------

const viaPage = entry(`${API}/posts`, {
  method: "POST",
  body: '{"title":"Hello"}',
  text: '{"id":"post-77aa01bc9"}',
  viaWorker: true,
  time: 20,
});
const viaWorker = entry(`${API}/posts`, {
  method: "POST",
  body: '{"title":"Hello"}',
  text: "",
  headers: [{ name: "Origin", value: APP }],
  at: 4,
  time: 9,
});

/** The entries as the panel has them when they came in one after the other. */
const added = (given: Entry[]): Entry[] => {
  let entries: Entry[] = [];
  for (const one of given) {
    entries = addEntry(entries, one);
  }
  return entries;
};

test("a call that a service worker passes on is one step: the headers the worker sent and the body the page got", () => {
  for (const order of [
    [viaPage, viaWorker],
    [viaWorker, viaPage],
  ]) {
    const entries = added(order);

    assert.equal(entries.length, 1);
    const step = itemAt(toSteps(entries), 0);
    assert.equal(step.responseBody, '{"id":"post-77aa01bc9"}');
    assert.deepEqual(step.headers, [{ name: "Origin", value: APP }]);
  }
});

const later = (item: Entry): Entry => ({
  ...item,
  startedDateTime: new Date(
    Date.parse(String(item.startedDateTime)) + 500
  ).toISOString(),
});

test("two like calls through a service worker stay two steps, and a call the worker makes by itself stays a step", () => {
  const own = entry(`${API}/sync`, { at: 700 });

  const entries = added([
    viaWorker,
    viaPage,
    later(viaWorker),
    later(viaPage),
    own,
  ]);

  assert.deepEqual(
    entries.map(({ request }) => request.url),
    [`${API}/posts`, `${API}/posts`, `${API}/sync`]
  );
});

test("a like call that did not go through the worker at that moment is not merged", () => {
  const answeredFromCache = entry(`${API}/me`, { viaWorker: true, time: 2 });
  const laterCall = entry(`${API}/me`, { at: 900 });

  assert.equal(added([answeredFromCache, laterCall]).length, 2);
});

test("an unrelated like call at the same moment stays a step: another answer, or the page was answered from a cache", () => {
  const page = entry(`${API}/me`, {
    viaWorker: true,
    time: 50,
    text: '{"id":"user-77aa01bc9"}',
  });
  const fromCache = {
    ...page,
    response: {
      ...page.response,
      _serviceWorkerResponseSource: "cache-storage",
    },
  };
  const otherUser = entry(`${API}/me`, {
    at: 10,
    text: '{"id":"user-4f9a2c7e11"}',
    headers: [bearer("other")],
  });

  assert.equal(added([page, otherUser]).length, 2);
  assert.equal(added([otherUser, page]).length, 2);
  assert.equal(
    added([fromCache, entry(`${API}/me`, { at: 10, text: "" })]).length,
    2
  );
  // A worker that also puts the answer into its cache reads it, so its copy has the same body.
  assert.equal(
    added([
      page,
      entry(`${API}/me`, { at: 10, text: '{"id":"user-77aa01bc9"}' }),
    ]).length,
    1
  );
});

// ---------- a response body Chrome did not deliver ----------

test("a step says when Chrome did not deliver its response body, and not when there was none", () => {
  const lost = (options: EntryOptions) =>
    entryToStep({
      ...entry(`${API}/a`, options),
      response: {
        ...entry(`${API}/a`, options).response,
        content: { mimeType: "application/json" },
      },
    });

  assert.equal(lost({}).bodyLost, true);
  assert.equal(lost({ status: 204 }).bodyLost, false);
  assert.equal(lost({ status: 0 }).bodyLost, false);
  assert.equal(lost({ method: "HEAD" }).bodyLost, false);
  assert.equal(entryToStep(entry(`${API}/a`)).bodyLost, false);
});

// ---------- tokens and ids ----------

test("links a bearer token in the base64 alphabet to the response that returned it", () => {
  const token = "+/9kPq2Zr7Xw1Lm4Vt8Bn3Hs6Yd0Cf5Gj==";
  const steps = [
    makeStep({
      method: "POST",
      url: `${API}/login`,
      response: { accessToken: token },
    }),
    makeStep({ url: `${API}/me`, headers: [bearer(token)] }),
  ];

  const { ts, bash } = generateBoth(steps);

  assert.ok(
    ts.includes(`{ authorization: \`Bearer \${login1.accessToken}\` }`)
  );
  assert.ok(bash.includes(`-H "authorization: Bearer \${R1_ACCESSTOKEN}"`));
  for (const script of [ts, bash]) {
    assert.ok(
      !script.includes("QADADDY_AUTHORIZATION") && !script.includes(token)
    );
  }
});

const graphql = (
  operationName: string,
  variables: unknown,
  response: unknown
): Step =>
  makeStep({
    method: "POST",
    url: `${API}/graphql`,
    headers: [JSON_TYPE],
    body: {
      operationName,
      query: "mutation ($id: ID!) { x(id: $id) { id } }",
      variables,
    },
    response,
  });

test("links GraphQL ids in the variables: base64 with padding, a URN, a global id", () => {
  for (const id of [
    "UG9zdDoxMjM0NQ==",
    "urn:example:post:7012345678901234567",
    "gid://shop/Product/1234567",
  ]) {
    const { links, unlinked } = correlate([
      graphql(
        "Create",
        { title: "Hello" },
        { data: { create: { post: { id } } } }
      ),
      graphql("Comment", { input: { postId: id } }, {}),
    ]);

    assert.deepEqual(
      links.map(({ toStep, where, at, fromPath }) => ({
        toStep,
        where,
        at,
        fromPath,
      })),
      [
        {
          toStep: 1,
          where: "body",
          at: ["variables", "input", "postId"],
          fromPath: ["data", "create", "post", "id"],
        },
      ],
      id
    );
    assert.deepEqual(unlinked, []);
  }
});

test("a URL and a timestamp are neither linked nor reported, and a URN no response returned is not reported", () => {
  const values = {
    when: "2026-12-15T10:00:00.000Z",
    image: "https://cdn1.example.com/a.png",
  };
  const steps = [
    makeStep({ url: `${API}/latest`, response: values }),
    makeStep({
      method: "POST",
      url: `${API}/a`,
      body: { ...values, about: "urn:example:post:7012345678901234567" },
    }),
  ];

  assert.deepEqual(correlate(steps), { links: [], unlinked: [], blocked: [] });
  assert.equal(isIdLike(values.when), false);
});

test("an id with a character that is special in a path is percent-encoded there", () => {
  const id = "gid://shop/Product/1234567";
  const { ts, bash } = generateBoth([
    makeStep({ method: "POST", url: `${API}/products`, response: { id } }),
    makeStep({ url: `${API}/products/${encodeURIComponent(id)}` }),
  ]);

  assert.ok(
    ts.includes(
      `\`\${BASE_URL}/products/\${encodeURIComponent(products1.id)}\``
    )
  );
  assert.ok(bash.includes(`"\${BASE_URL}/products/$(urlencode "\${R1_ID}")"`));
  assert.match(bash, /^urlencode\(\)/mu);
});

test("the hash of a persisted GraphQL query belongs to the page, so it is not reported as an old record", () => {
  const sha256Hash =
    "ecf4edb46db40b5132295c0291d62fb65d6759a9eedfa4d5d612dd5ec54a6b38";
  const steps = [
    makeStep({
      method: "POST",
      url: `${API}/graphql`,
      body: {
        operationName: "Feed",
        variables: {},
        extensions: { persistedQuery: { version: 1, sha256Hash } },
      },
    }),
  ];

  assert.deepEqual(correlate(steps).unlinked, []);
  assert.ok(
    generateBash(steps, []).includes(sha256Hash),
    "it is sent as recorded"
  );
});

test("headers that only describe the connection are never linked, whatever a response returned", () => {
  const host = "member-api2.example.com";
  const url = `https://${host}/config/v1-4f9a2c7e11`;
  const headers = (
    [
      [":authority", host],
      [":path", "/config/v1-4f9a2c7e11"],
      ["Host", host],
      ["Referer", `https://${host}/app`],
      ["Origin", `https://${host}`],
    ] satisfies [name: string, value: string][]
  ).map(([name, value]) => ({ name, value }));
  const steps = [
    makeStep({
      url: `https://${host}/boot`,
      response: {
        host,
        path: "/config/v1-4f9a2c7e11",
        app: `https://${host}/app`,
        origin: `https://${host}`,
      },
    }),
    makeStep({ url, headers }),
  ];

  const { links } = correlate(steps);

  assert.deepEqual(
    links.filter(({ where }) => where === "header"),
    []
  );
  assert.doesNotMatch(
    generateBash(steps, links),
    /:authority|:path|Host:|Referer/u
  );
});

// ---------- a page on one address, its API on another ----------

test("both addresses are variables: the API as the base URL, the page as the Origin", () => {
  const steps = [
    makeStep({
      method: "POST",
      url: `${API}/posts`,
      headers: [{ name: "Origin", value: APP }],
    }),
  ];

  const { ts, bash } = generateBoth(steps);

  assert.match(
    bash,
    /^BASE_URL=\$\{BASE_URL:-'https:\/\/member-api\.example\.com'\}\nBASE_URL_2=\$\{BASE_URL_2:-'https:\/\/app\.example\.com'\}$/mu
  );
  assert.ok(
    bash.includes(
      `R1=$(call -X POST "\${BASE_URL}/posts" \\\n  -H "Origin: \${BASE_URL_2}")`
    )
  );
  assert.match(
    ts,
    /^const BASE_URL_2 = process\.env\.BASE_URL_2 \?\? "https:\/\/app\.example\.com";$/mu
  );
  assert.ok(ts.includes("{ Origin: BASE_URL_2 }"));
});

test('an Origin of "null" is sent as recorded', () => {
  const { bash } = generateBoth([
    makeStep({
      method: "POST",
      url: `${API}/posts`,
      headers: [{ name: "Origin", value: "null" }],
    }),
  ]);

  assert.ok(bash.includes("-H 'Origin: null'"));
  assert.doesNotMatch(bash, /BASE_URL_2/u);
});

test("a token goes only to the address it was recorded for", () => {
  const steps = [
    makeStep({ url: `${API}/me`, headers: [bearer("member-token-1")] }),
    makeStep({ url: `${STATS}/events`, headers: [bearer("stats-token-2")] }),
    makeStep({ url: `${API}/posts`, headers: [bearer("member-token-1")] }),
    makeStep({ url: `${APP}/config`, headers: [bearer("member-token-1")] }),
  ];

  const { bash, ts } = generateBoth(steps);
  const open = generateBoth(steps, { redact: false });

  assert.ok(
    bash.includes(
      `"\${BASE_URL}/me" \\\n  -H "authorization: $QADADDY_AUTHORIZATION"`
    )
  );
  assert.ok(
    bash.includes(
      `"\${BASE_URL_2}/events" \\\n  -H "authorization: $QADADDY_AUTHORIZATION_2"`
    )
  );
  assert.ok(
    bash.includes(
      `"\${BASE_URL}/posts" \\\n  -H "authorization: $QADADDY_AUTHORIZATION"`
    )
  );
  assert.ok(
    bash.includes(
      `"\${BASE_URL_3}/config" \\\n  -H "authorization: $QADADDY_AUTHORIZATION"`
    ),
    "one value sent to two addresses is one variable"
  );
  assert.ok(
    ts.includes(
      `\`\${BASE_URL_2}/events\`, { authorization: QADADDY_AUTHORIZATION_2 }`
    )
  );
  assert.ok(
    open.bash.includes(
      `QADADDY_AUTHORIZATION_2=\${QADADDY_AUTHORIZATION_2:-'Bearer stats-token-2'}`
    )
  );
  for (const script of [bash, ts]) {
    assert.doesNotMatch(script, /member-token|stats-token/u);
  }
});

const key = (name: string, value: string): NamedValue => ({ name, value });

test("the variable for a second address never takes the name of another header", () => {
  for (const last of [API, STATS, APP]) {
    const steps = [
      makeStep({ url: `${API}/a`, headers: [key("x-api-key", "member-1")] }),
      makeStep({ url: `${STATS}/b`, headers: [key("x-api-key", "stats-2")] }),
      makeStep({ url: `${last}/c`, headers: [key("x-api-key-2", "other-3")] }),
    ];

    const { bash } = generateBoth(steps, { redact: false });

    assert.ok(
      bash.includes(`QADADDY_X_API_KEY=\${QADADDY_X_API_KEY:-'member-1'}`)
    );
    assert.ok(
      bash.includes('/b" \\\n  -H "x-api-key: $QADADDY_X_API_KEY_3"') &&
        bash.includes(`QADADDY_X_API_KEY_3=\${QADADDY_X_API_KEY_3:-'stats-2'}`)
    );
    assert.ok(
      bash.includes('/c" \\\n  -H "x-api-key-2: $QADADDY_X_API_KEY_2"') &&
        bash.includes(`QADADDY_X_API_KEY_2=\${QADADDY_X_API_KEY_2:-'other-3'}`)
    );
  }
});

test("with several addresses the note says which cookie is needed and for which address", () => {
  const steps = [
    makeStep({ url: `${APP}/config` }),
    makeStep({
      url: `${API}/me`,
      headers: [{ name: "Cookie", value: "sid=1" }],
    }),
  ];

  assert.match(
    cookieNote(steps),
    /the session cookie that the browser had, as QADADDY_COOKIE_2 \(for https:\/\/member-api\.example\.com\)\./u
  );
  assert.match(
    cookieNote(steps.slice(1)),
    /the session cookie that the browser had, as QADADDY_COOKIE\./u
  );
});

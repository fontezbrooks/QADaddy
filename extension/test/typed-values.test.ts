// Which values of a recording are offered for an ending that is new in each run, and where each one is sent (lib/typed-values.ts).
// What a script makes of a ticked one is in unique-scripts.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";

import { addEvents } from "../lib/actions.ts";
import { chainOf } from "../lib/recording.ts";
import { findTypedValues, isGuess } from "../lib/typed-values.ts";
import type { Entry } from "../lib/types.ts";
import { API, click, event, fill, password } from "./action-events.ts";
import { harEntry } from "./helpers.ts";
import type { EntryMore } from "./helpers.ts";

const FORM = "application/x-www-form-urlencoded";
const UUID = "11111111-1111-4111-8111-111111111111";

/** A call to the API that was sent at this second. */
const call = (
  second: number,
  method: string,
  path: string,
  more: EntryMore = {}
): Entry => harEntry({ method, url: `${API}${path}`, second, ...more });
const post = (body: unknown, more: EntryMore = {}): Entry =>
  call(10, "POST", "/rooms", { body, ...more });

interface Choices {
  uniqueValues?: string[];
  untickedLinks?: string[];
}
/** What is found in a recording of these calls, with these events of the page. */
const found = (
  entries: Entry[],
  events: unknown[] = [],
  { uniqueValues = [], untickedLinks = [] }: Choices = {}
) =>
  findTypedValues(
    { actions: addEvents([], events), uniqueValues },
    chainOf({ entries, origins: [], untickedLinks })
  );
const offered = (entries: Entry[], events: unknown[] = []): string[] =>
  found(entries, events).map(({ value }) => value);
/** The places of the value, if it is found. */
const placesOf = (
  entries: Entry[],
  value: string,
  events: unknown[] = []
): string[] =>
  found(entries, events)
    .filter((one) => one.value === value)
    .flatMap(({ places }) => places.map(({ key }) => key));

// ---------- what was typed, when clicks were recorded ----------

test("with clicks, a typed text that a body sends is offered, and a text that nobody typed is not", () => {
  assert.deepEqual(
    offered(
      [post({ name: "Boardroom", note: "made by the page" })],
      [fill(1, "Name", "Boardroom"), click(2, "Create")]
    ),
    ["Boardroom"]
  );
});

test("with clicks but nothing typed, nothing is offered", () => {
  assert.deepEqual(
    offered([post({ name: "Boardroom" })], [click(2, "Create")]),
    []
  );
});

test("a text that was typed only after the call is no proof for it", () => {
  assert.deepEqual(
    offered(
      [post({ name: "Boardroom" })],
      [click(2, "Create"), fill(12, "Search", "Boardroom")]
    ),
    []
  );
});

test("what the page makes of a typed text is offered too: without its spaces, in small letters, as a slug", () => {
  assert.deepEqual(
    offered(
      [
        post({
          name: "Café Nord",
          slug: "cafe-nord",
          email: "jane@example.com",
        }),
      ],
      [fill(1, "Name", " Café Nord "), fill(2, "Mail", "Jane@Example.com")]
    ),
    ["Café Nord", "cafe-nord", "jane@example.com"]
  );
});

test("a typed text without a letter or a digit is compared as it is", () => {
  assert.deepEqual(
    offered([post({ a: "🎉", b: "🎈" })], [fill(1, "Sign", "🎉")]),
    ["🎉"]
  );
});

test("a typed name with a number in it is offered, though it looks like an id", () => {
  assert.deepEqual(
    offered(
      [post({ name: "Conference-Room-42" })],
      [fill(1, "Name", "Conference-Room-42")]
    ),
    ["Conference-Room-42"]
  );
});

test("a typed name is offered also when an earlier answer holds it", () => {
  assert.deepEqual(
    offered(
      [
        call(1, "GET", "/rooms", { response: [{ name: "Boardroom" }] }),
        post({ name: "Boardroom" }),
      ],
      [fill(2, "Name", "Boardroom")]
    ),
    ["Boardroom"]
  );
});

test("what was chosen from a list is not offered: a select, a radio button, an option behind a field", () => {
  const chosen: Record<string, unknown[]> = {
    "a select": [
      event("select", 1, {
        element: { tag: "select", name: "Size" },
        value: "Large",
      }),
    ],
    "a radio button": [
      event("check", 1, { element: { tag: "input", name: "Large" } }),
    ],
    "an option behind a field": [
      fill(1, "Size", "Large"),
      click(2, "Large", { element: { tag: "li", name: "Large" } }),
    ],
    "a list that takes several": [
      fill(1, "Size", "Large"),
      event("select", 2, {
        element: { tag: "select", name: "Size" },
        value: "Small, Large",
        values: ["Small", "Large"],
      }),
    ],
  };
  for (const [what, events] of Object.entries(chosen)) {
    assert.deepEqual(offered([post({ size: "Large" })], events), [], what);
  }
});

test("a name is offered also when it is chosen from a list after the call that made it", () => {
  assert.deepEqual(
    offered(
      [
        post({ name: "Boardroom" }),
        call(20, "POST", "/plans", { body: { room: "Boardroom" } }),
      ],
      [
        fill(1, "Name", "Boardroom"),
        event("select", 15, {
          element: { tag: "select", name: "Room" },
          value: "Boardroom",
        }),
      ]
    ),
    ["Boardroom"]
  );
});

// ---------- a guess, when no clicks were recorded ----------

test("without clicks the plain texts of JSON and form bodies are offered, in nested fields and lists too, each once", () => {
  assert.deepEqual(
    offered([
      post({
        name: "Boardroom",
        seats: { label: "Window seat" },
        tags: ["blue one", { text: "green one" }],
      }),
      call(11, "POST", "/desks", {
        body: "title=Desk+by+the+door&again=Boardroom",
        type: FORM,
      }),
    ]),
    ["Boardroom", "Window seat", "blue one", "green one", "Desk by the door"]
  );
});

test("without clicks a text that an earlier answer held is not offered", () => {
  assert.deepEqual(
    offered([
      call(1, "GET", "/rooms", { response: [{ kind: "meeting" }] }),
      post({ name: "Boardroom", use: "meeting" }),
    ]),
    ["Boardroom"]
  );
});

test("without clicks the words of a program are not offered: a type, a time zone, a language, a constant, a GraphQL text", () => {
  assert.deepEqual(
    offered([
      post({ type: "wall", a: "America/Chicago", b: "en-US", c: "IN_USE" }),
      call(11, "POST", "/graphql", {
        body: {
          operationName: "AddRoom",
          query: "mutation AddRoom($name: String!) { add(name: $name) { id } }",
          variables: { name: "Boardroom" },
        },
      }),
    ]),
    ["Boardroom"]
  );
});

test("it is a guess without clicks, or with an embedded frame in which nobody saw the typing", () => {
  const frame = event("frame", 3, { element: { tag: "iframe", name: "" } });
  const guesses = [
    [],
    [event("open", 0, {})],
    [fill(1, "Name", "Boardroom"), frame],
    [fill(1, "Name", "Boardroom")],
  ].map((events) => isGuess(addEvents([], events)));

  assert.deepEqual(guesses, [true, true, true, false]);
  assert.deepEqual(
    offered(
      [post({ name: "Boardroom", note: "In the frame" })],
      [fill(1, "Name", "Boardroom"), frame]
    ),
    ["Boardroom", "In the frame"]
  );
});

// ---------- never offered ----------

const NEVER: Record<string, Record<string, unknown>> = {
  "an id": { ref: UUID },
  "a long number as text": { ref: "73245678" },
  "a random text": { ref: "a8f3k2m9x7q1" },
  "a field that is named as an id": { roomId: "north", room_id: "south" },
  "a number": {
    seats: 12,
    more: "12",
    price: "1,200.50 €",
    phone: "+1 (555) 010-9999",
  },
  "a date or a time": {
    a: "2026-12-18",
    b: "18.12.2026",
    c: "10:30 am",
    d: "2026-12-18T10:30:00Z",
    e: "Dec 18, 2026",
    f: "18 December 2026",
  },
  "true or false": {
    a: true,
    b: "true",
    c: "false",
    d: "on",
    e: "no",
    f: null,
  },
  "a link": {
    a: "https://example.com/a b",
    b: "www.example.com",
    c: "example.com/rooms",
    d: "/rooms/blue",
    e: "mailto:jane@example.com",
  },
  "an empty text": { a: "", b: "  \n" },
  "several addresses in one text": { to: "a@example.com, b@example.com" },
};
for (const [what, body] of Object.entries(NEVER)) {
  test(`never offered, typed or not: ${what}`, () => {
    const typed = Object.values(body).map((value, index) =>
      fill(1 + index / 10, `Field ${index}`, String(value))
    );

    assert.deepEqual(offered([post(body)]), [], "as a guess");
    assert.deepEqual(offered([post(body)], typed), [], "as typed");
  });
}

test("a secret is never offered: by the name of its field, as a token under a plain name, and the same text in another field", () => {
  const body = {
    apiToken: "plain words",
    pin: "my own pin",
    user: { newPassword: "open sesame" },
    note: "open sesame",
    jwt: "some words",
    other: "eyJhbGciOiJub25lIn0.eyJleHAiOjF9.c2ln",
  };
  const typed = [
    fill(1, "Token", "plain words"),
    fill(2, "Pin", "my own pin"),
    fill(3, "Note", "open sesame"),
    fill(4, "Jwt", "some words"),
    fill(5, "Other", "eyJhbGciOiJub25lIn0.eyJleHAiOjF9.c2ln"),
  ];

  for (const { user, ...rest } of [body, { ...body, user: {} }]) {
    const [own, other] = [post(rest), call(11, "POST", "/me", { body: user })];
    assert.deepEqual(
      offered([own, other]).filter((value) => value !== "open sesame"),
      []
    );
    assert.deepEqual(
      offered([own, other], typed).filter((value) => value !== "open sesame"),
      []
    );
  }
  assert.ok(!offered([post(body)]).includes("open sesame"));
  assert.ok(!offered([post(body)], typed).includes("open sesame"));
});

test("a text with a secret of another call in it is not offered", () => {
  const secret = "correct horse battery";
  const signIn = call(1, "POST", "/session", { body: { password: secret } });
  const typed = [fill(2, "Name", `Room of ${secret}`)];

  assert.deepEqual(
    offered([signIn, post({ name: `Room of ${secret}` })], typed),
    []
  );
});

test("what was typed into a password field is never offered, whatever the field of the body is called", () => {
  assert.deepEqual(
    offered(
      [post({ phrase: "open sesame", name: "Boardroom" })],
      [
        fill(1, "Phrase", "open sesame", { isPassword: true }),
        password(2),
        fill(3, "Name", "Boardroom"),
      ]
    ),
    ["Boardroom"]
  );
});

test("nothing of a sign-in is offered: not the account, also where it is sent again, and not when it is asked for alone", () => {
  const typed = [
    fill(0.1, "Company", "Acme Rooms"),
    fill(0.2, "User", "jane"),
    fill(0.3, "Mail", "jane@example.com"),
    fill(5, "Name", "Boardroom"),
  ];
  const room = post({ name: "Boardroom", owner: "jane" });
  const signIns: Record<string, Entry[]> = {
    "in one call": [
      call(1, "POST", "/session", {
        body: { company: "Acme Rooms", user: "jane", password: "secret-1" },
      }),
    ],
    "in two calls": [
      call(1, "POST", "/who", { body: { username: "jane" } }),
      call(2, "POST", "/session", { body: { password: "secret-1" } }),
    ],
    "by a link in a mail": [
      call(1, "POST", "/sign-in/magic-link", {
        body: { email: "jane@example.com", as: "jane" },
      }),
    ],
  };
  for (const [what, entries] of Object.entries(signIns)) {
    assert.deepEqual(offered([...entries, room]), ["Boardroom"], what);
    assert.deepEqual(offered([...entries, room], typed), ["Boardroom"], what);
  }
});

test("a value that an earlier answer gave is linked, so it is not offered, and it is when the link is unticked", () => {
  const entries = [
    call(1, "GET", "/next", { response: { name: "Conference-Room-42" } }),
    post({ name: "Conference-Room-42" }),
  ];
  const typed = [fill(2, "Name", "Conference-Room-42")];

  assert.deepEqual(offered(entries, typed), []);
  assert.deepEqual(
    found(entries, typed, { untickedLinks: ['1:body:["name"]'] }).map(
      ({ value }) => value
    ),
    ["Conference-Room-42"]
  );
});

test("a value of a call that the scripts leave out is not offered", () => {
  const action = post(
    { name: "Boardroom" },
    { headers: { "Next-Action": "abc" }, mimeType: "text/x-component" }
  );

  assert.deepEqual(offered([action], [fill(1, "Name", "Boardroom")]), []);
});

// Only half of these could change, and then the test fails. So there is no tick for them.
const NO_ENDING: Record<string, Entry> = {
  "in a header": call(20, "GET", "/a", { headers: { "X-Room": "Boardroom" } }),
  "in a body that is neither JSON nor a form": call(20, "POST", "/a", {
    body: "<room>Boardroom</room>",
    type: "application/xml",
  }),
  "as the name of a field": call(20, "PUT", "/a", {
    body: { seats: { Boardroom: 4 } },
  }),
  "as the name of a parameter": call(20, "GET", "/a?Boardroom=4"),
};
for (const [where, later] of Object.entries(NO_ENDING)) {
  test(`not offered, because no ending can be put there: a later call has the value ${where}`, () => {
    const typed = [fill(1, "Name", "Boardroom")];

    assert.deepEqual(offered([post({ name: "Boardroom" })], typed), [
      "Boardroom",
    ]);
    assert.deepEqual(offered([post({ name: "Boardroom" }), later], typed), []);
  });
}

for (const [where, more] of [
  ["in a header", { headers: { "X-Room": "Boardroom" } }],
  [
    "in a body that is neither JSON nor a form",
    { body: "check Boardroom", type: "text/plain" },
  ],
] satisfies [string, EntryMore][]) {
  const check = (second: number): Entry =>
    call(second, "POST", "/check?name=Boardroom", more);
  const entriesWith = (second: number): Entry[] => [
    check(second),
    post({ name: "Boardroom" }),
  ];

  test(`not offered: a call between the typing and the first body with the value has it ${where}`, () => {
    assert.deepEqual(
      offered(entriesWith(9), [fill(4, "Name", "Boardroom")]),
      []
    );
    assert.deepEqual(offered(entriesWith(9)), []);
    // sent before anybody typed it, so it is another thing with that name
    assert.deepEqual(offered(entriesWith(0), [fill(4, "Name", "Boardroom")]), [
      "Boardroom",
    ]);
  });
}

const made = (response: unknown): Entry =>
  post({ name: "Boardroom" }, { response });
test("not offered: the way to a linked id goes through a field with that name", () => {
  const typed = [fill(1, "Name", "Boardroom")];
  const use = call(20, "GET", `/rooms/${UUID}`);

  assert.deepEqual(offered([made({ id: UUID }), use], typed), ["Boardroom"]);
  assert.deepEqual(
    offered([made({ rooms: { Boardroom: { id: UUID } } }), use], typed),
    []
  );
});

test("not offered: the call changes the record with that name, so its address has the recorded name", () => {
  const typed = [fill(1, "Name", "Boardroom")];
  const change = call(10, "PUT", "/rooms/Boardroom", {
    body: { name: "Boardroom" },
  });

  assert.deepEqual(offered([change], typed), []);
});

test("a header or a field name that was there before the value was typed does not keep it from the list", () => {
  const entries = [
    call(1, "GET", "/a", {
      headers: { "X-Team": "Boardroom" },
      response: { Boardroom: 1 },
    }),
    post({ name: "Boardroom" }, { headers: { "X-Team": "Boardroom" } }),
    call(20, "PUT", "/b", { body: { Boardroom: 2 } }),
  ];

  assert.deepEqual(offered(entries, [fill(2, "Name", "Boardroom")]), [
    "Boardroom",
  ]);
});

// ---------- where it is sent ----------

test("the name that the site made of it for the address of its page is a place too", () => {
  const entries = [
    post({ name: "Board Room" }),
    call(11, "GET", "/rooms/board-room"),
    call(12, "GET", "/rooms/board-rooms"),
  ];

  assert.deepEqual(
    placesOf(entries, "Board Room", [fill(1, "Name", "Board Room")]),
    ['0:body:["name"]', "1:path:2"]
  );
});

test("a word that an earlier call had in the same parameter is not the typed one", () => {
  const entries = [
    call(1, "GET", "/a?view=rooms&free=x"),
    post({ name: "rooms" }),
    call(11, "GET", "/b?view=rooms&name=rooms"),
  ];

  assert.deepEqual(placesOf(entries, "rooms", [fill(2, "Name", "rooms")]), [
    '1:body:["name"]',
    "2:query:1",
  ]);
});

test("the places: each field of a body, the query of any call, and the path of a later one", () => {
  const entries = [
    call(1, "GET", "/free?name=Board%20room"),
    post({ name: "Board room", copies: [{ of: "Board room" }] }),
    call(11, "POST", "/log", { body: "room=Board+room&x=1", type: FORM }),
    call(12, "GET", "/rooms/Board%20room/seats?in=Board+room"),
  ];

  assert.deepEqual(
    placesOf(entries, "Board room", [fill(0.5, "Name", "Board room")]),
    [
      "0:query:0",
      '1:body:["name"]',
      '1:body:["copies",0,"of"]',
      "2:form:0",
      "3:path:2",
      "3:query:0",
    ]
  );
});

test("a word of the address stays, also when it was typed as a name: /rooms stands there before the name was sent", () => {
  assert.deepEqual(
    placesOf(
      [post({ name: "rooms" }), call(11, "GET", "/rooms/rooms")],
      "rooms",
      [fill(1, "Name", "rooms")]
    ),
    ['0:body:["name"]']
  );
});

test("a longer text with the value as a word of its own is a place, a part of another word is not", () => {
  const later = [
    "name eq 'Boardroom'",
    "Boardroom, Lobby",
    '{"room":"Boardroom"}',
    "Boardrooms",
    "Old-Boardroom",
    "me@Boardroom",
    "x/Boardroom",
    "Boardroom.pdf",
    "boardroom",
  ].map((filter, index) =>
    call(20 + index, "GET", `/rooms?filter=${encodeURIComponent(filter)}`)
  );

  assert.deepEqual(
    placesOf([post({ name: "Boardroom" }), ...later], "Boardroom", [
      fill(1, "Name", "Boardroom"),
    ]),
    ['0:body:["name"]', "1:query:0", "2:query:0", "3:query:0"]
  );
});

test("a short value is looked for as a whole only, because it can be any word of a longer text", () => {
  assert.deepEqual(
    placesOf(
      [post({ name: "to" }), call(20, "GET", "/rooms?filter=from+a+to+b")],
      "to",
      [fill(1, "Name", "to")]
    ),
    ['0:body:["name"]']
  );
});

test("another text that was typed itself is left alone, though the value is in it", () => {
  assert.deepEqual(
    placesOf(
      [post({ name: "Boardroom", note: "The Boardroom upstairs" })],
      "Boardroom",
      [fill(1, "Name", "Boardroom"), fill(2, "Note", "The Boardroom upstairs")]
    ),
    ['0:body:["name"]']
  );
});

test("without clicks a longer text is a guess, so the value in it is a place", () => {
  const entries = [
    post({ name: "Boardroom" }),
    call(20, "POST", "/search", { body: { filter: "name eq 'Boardroom'" } }),
  ];

  assert.deepEqual(placesOf(entries, "Boardroom"), [
    '0:body:["name"]',
    '1:body:["filter"]',
  ]);
  // and it is not offered itself: with both ticked, the name in it would stay the old one
  assert.deepEqual(offered(entries), ["Boardroom"]);
});

test("without clicks a longer name with a page of its own is a name of its own, and not a place of the shorter one", () => {
  const entries = [
    post({ name: "Board room" }),
    call(20, "POST", "/rooms", { body: { name: "Board room North" } }),
    call(30, "GET", "/rooms/board-room-north"),
  ];

  assert.deepEqual(offered(entries), ["Board room", "Board room North"]);
  assert.deepEqual(placesOf(entries, "Board room"), ['0:body:["name"]']);
  assert.deepEqual(placesOf(entries, "Board room North"), [
    '1:body:["name"]',
    "2:path:2",
  ]);
});

const query = (text: string): Entry =>
  call(10, "POST", "/graphql", { body: { query: text } });
test("in the text of a GraphQL query only a value in quotes is a place", () => {
  const typed = [fill(1, "Name", "room")];

  assert.deepEqual(
    placesOf([query('mutation { add(name: "room") { id } }')], "room", typed),
    ['0:body:["query"]']
  );
  assert.deepEqual(offered([query("{ room { id } }")], typed), []);
});

test("a value with quotes, line ends and signs outside ASCII is found as it is", () => {
  const value = 'Söhne\'s "big" room\n$(id) `x` 会議室';

  assert.deepEqual(
    placesOf([post({ name: value })], value, [fill(1, "Name", value)]),
    ['0:body:["name"]']
  );
});

// ---------- the tick ----------

test("only what is offered can be ticked: a tick for a secret or for an unknown text does nothing", () => {
  const entries = [
    call(5, "POST", "/seats", { body: { name: "Window" } }),
    post({ name: "Boardroom", password: "open sesame" }),
  ];

  assert.deepEqual(
    found(entries, [], {
      uniqueValues: ["Window", "open sesame", "nowhere", ""],
    }).map(({ value, isTicked }) => [value, isTicked]),
    [["Window", true]]
  );
});

const isFieldName = (name: string, response: unknown): boolean[] =>
  found([post({ name }, { response })], [fill(1, "Name", name)]).map(
    (one) => one.isFieldName
  );
test("a field of an answer with the name of the value is noted, unless the site had that name before", () => {
  assert.deepEqual(isFieldName("Boardroom", { rooms: { Boardroom: {} } }), [
    true,
  ]);
  assert.deepEqual(isFieldName("name", { name: "name" }), [false]);
  assert.deepEqual(isFieldName("Boardroom", { name: "Boardroom" }), [false]);
});

// The one place where a recorded or a live value becomes a text of the file for an AI tool: which names are shown, and what is said of a value.

import assert from "node:assert/strict";
import { test } from "node:test";

import type { Json } from "../../extension/lib/types.ts";
import { ORDINARY_WORDS, isOrdinary } from "../../extension/lib/words.ts";
import {
  fieldLines,
  headerKind,
  kindOf,
  makeAddress,
  makeNames,
} from "../shapes.ts";

const UUID = "3f0c2a5e-8d41-4b7a-9c66-1e2d3c4b5a69";

// ---------- names ----------

test("the names of ordinary APIs are shown, however their words are joined", () => {
  for (const name of [
    "id",
    "assetIds",
    "assetIDs",
    "created_at",
    "createdAt",
    "X-CSRF-Token",
    "x-request-id",
    "Content-Type",
    "ACCESS_TOKEN",
    "addressLine1",
    "__typename",
    "$ref",
    "@type",
    "room.json",
    "v1",
    "sign-in",
    "OAuth2",
    "oauthToken",
  ]) {
    assert.ok(isOrdinary(name), name);
  }
});

const SECRET_NAMES = [
  "Xk7pQ2",
  "a7Z",
  UUID,
  "739261",
  "door739261x",
  "v73",
  "id739261",
  "sesamopen",
  "open sesame",
  "open-sesame",
  "correct-horse-battery-staple",
  "kqzvwxjhgfdplm",
  "kqzv-wxjh-gfdp",
  "marker-Secret/7Qx2",
  "n3w-T0k3n-kqp456wvu654",
  "eyJhbGciOiJub25lIn0.eyJhIjoxfQ.x1",
  "P@ss,w0rdTail#1",
  "Grün7Tail",
  "jane@example.com",
  "jane-doe",
  "id\u200B",
  "id\n",
  "id`",
  "id--id",
  "-id",
  "$@_id",
  "",
];
test("a name with a digit, a random part, another sign or a word that is not ordinary is not shown", () => {
  for (const name of SECRET_NAMES) {
    assert.ok(!isOrdinary(name), JSON.stringify(name));
    assert.match(makeNames()(name), /^\{hidden 1\}$/u);
  }
});

test("a row of more than six ordinary words is no name: the words of a passphrase can be ordinary", () => {
  assert.ok(isOrdinary("date-time-zone-name-list-id"));
  assert.ok(!isOrdinary("date-time-zone-name-list-id-key"));
});

test("the same hidden name has the same number everywhere in a file, and another one has another", () => {
  const nameOf = makeNames();

  assert.deepEqual(["nombre", "id", "precio", "nombre"].map(nameOf), [
    "{hidden 1}",
    "id",
    "{hidden 2}",
    "{hidden 1}",
  ]);
});

test("random texts are not shown as names", () => {
  // the same texts in each run
  let seed = 7;
  const next = (below: number): number => {
    seed = (seed * 48_271) % 2_147_483_647;
    return seed % below;
  };
  const signs = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
  for (const alphabet of [signs, signs.slice(0, 26), `${signs}0123456789`]) {
    const texts = Array.from({ length: 20_000 }, () =>
      Array.from({ length: 8 }, () =>
        alphabet.charAt(next(alphabet.length))
      ).join("")
    );
    assert.deepEqual(texts.filter(isOrdinary), []);
  }
});

test("the list has no first name, no single letter and nothing but small letters and a number", () => {
  assert.ok(ORDINARY_WORDS.size > 3000);
  for (const word of ORDINARY_WORDS) {
    assert.match(word, /^[a-z]{1,}\d{0,3}$/u);
    assert.ok(word.length > 1, word);
  }
  for (const word of ["john", "nick", "hunter2", "letmein", "mango"]) {
    assert.ok(!ORDINARY_WORDS.has(word), word);
  }
});

// ---------- values ----------

const KINDS: [value: Json, kind: string][] = [
  [null, "null"],
  [true, "true or false"],
  [false, "true or false"],
  [0, "number"],
  [739_261, "number"],
  ["", "empty"],
  [UUID, "uuid"],
  [UUID.toUpperCase(), "uuid"],
  [[], "list of 0"],
  [[1, 2, 3], "list of 3"],
  [{}, "object"],
  ["room name is already taken", "text, 26 characters"],
  ["x".repeat(1234), "text, 1,234 characters"],
];
test("a value is told as its kind", () => {
  for (const [value, kind] of KINDS) {
    assert.equal(kindOf(value), kind);
  }
});

test("a short text does not tell how long it is: a PIN, a password and a yes look the same", () => {
  const kinds = ["y", "no", "7392", "hunter2", "marker-Secret/7Qx2"].map(
    (text) => kindOf(text)
  );

  assert.deepEqual([...new Set(kinds)], ["text, under 20 characters"]);
  assert.equal(kindOf("x".repeat(19)), "text, under 20 characters");
  assert.equal(kindOf("x".repeat(20)), "text, 20 characters");
});

test("of a header only a type that everybody uses is told", () => {
  const type = "application/json";
  assert.equal(headerKind("Content-Type", `${type}; charset=utf-8`), type);
  assert.equal(headerKind("content-type", "TEXT/HTML"), "text/html");
  assert.equal(headerKind("X-Note", type), "text, under 20 characters");
  assert.equal(
    headerKind("Content-Type", "image/Xk7pQ2"),
    "text, under 20 characters"
  );
});

// ---------- addresses ----------

test("an address shows its ordinary words, and everything else as a kind", () => {
  const address = makeAddress(makeNames());

  assert.equal(
    address(
      `/api/v1/rooms/${UUID}/assets/4815/Xk7pQ2/open%20sesame?page=2&Xk7pQ2=1&q=a%26b=c&to=/x?y=1&empty=&kqzvx`
    ),
    "/api/v1/rooms/{uuid}/assets/{number}/{hidden 1}/{hidden 2}?page={text, under 20 characters}&{hidden 1}={text, under 20 characters}&{hidden 3}={text, under 20 characters}&to={text, under 20 characters}&empty=&{hidden 4}"
  );
});

test("an address can come in pieces, and a form begins with a name", () => {
  const address = makeAddress(makeNames());
  assert.equal(
    ["/rooms/", "/assets?id=", "&name=Xk7", "pQ2"].map(address).join("*"),
    "/rooms/*/assets?id=*&name={text, under 20 characters}*{text, under 20 characters}"
  );

  const form = makeAddress(makeNames(), "name");
  assert.equal(
    form("user%5Bpassword%5D=Xk7pQ2&x/y=1"),
    "user.password={text, under 20 characters}&{hidden 1}={text, under 20 characters}"
  );
});

// ---------- the fields of a body ----------

test("the fields of an answer are lines with a place and a kind, and the items of a list are one place", () => {
  const rooms = [
    { id: UUID, name: "Lobby", seats: 4, tags: [] },
    { id: UUID, name: "a room with a long name", seats: null, tags: ["x"] },
  ];

  assert.deepEqual(
    fieldLines({ data: { rooms, total: 2, Xk7pQ2: true } }, makeNames()),
    [
      "data.rooms: list of 2",
      "data.rooms[].id: uuid",
      "data.rooms[].name: text",
      "data.rooms[].seats: number or null",
      "data.rooms[].tags: list",
      "data.rooms[].tags[]: text, under 20 characters",
      "data.total: number",
      "data.{hidden 1}: true or false",
    ]
  );
});

test("a name that is percent-encoded in an address is read as what it is", () => {
  const address = makeAddress(makeNames());

  assert.equal(
    address("/api/%72ooms/Xk7%70Q2/Xk7pQ2?%24filter=1"),
    "/api/rooms/{hidden 1}/{hidden 1}?$filter={text, under 20 characters}"
  );
});

test("an answer that is no object is told as a whole", () => {
  const whole: [value: Json, line: string][] = [
    ["open sesame", "the whole answer: text, under 20 characters"],
    [[], "the whole answer: list of 0"],
    [{}, "the whole answer: object without fields"],
    [null, "the whole answer: null"],
  ];
  for (const [value, line] of whole) {
    assert.deepEqual(fieldLines(value, makeNames()), [line]);
  }
});

test("an object that is keyed by ids is one place and not a line for each", () => {
  const byId = Object.fromEntries(
    Array.from({ length: 500 }, (_, at) => [`k${at}Xz`, { name: "x" }])
  );
  const nameOf = makeNames();

  assert.deepEqual(fieldLines({ byId, id: 1 }, nameOf), [
    "byId.{hidden}.name: text, under 20 characters",
    "id: number",
  ]);
});

test("a long answer keeps the places that differ and says how many are not listed", () => {
  const wide = Object.fromEntries(
    [...ORDINARY_WORDS].slice(0, 900).map((word) => [word, 1])
  );
  const last = [...ORDINARY_WORDS][899] ?? "";
  const lines = fieldLines(wide, makeNames(), [[last]]);

  assert.ok(lines.join("\n").length < 3500, String(lines.length));
  assert.ok(lines.includes(`${last}: number`));
  assert.match(lines.at(-1) ?? "", /^… [\d,]+ more places$/u);
});

test("an answer that goes on and on inside itself ends somewhere", () => {
  const deep: Json = JSON.parse(`${"[".repeat(3000)}1${"]".repeat(3000)}`);

  const lines = fieldLines(deep, makeNames());
  assert.ok(lines.length < 30);
  assert.match(lines.at(-1) ?? "", /more inside$/u);
});

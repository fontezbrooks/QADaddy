// Which part of a path becomes a parameter in the description of an API. A value that stays in the path is in the file for good, so a part
// that is in doubt becomes a parameter and is told.

import assert from "node:assert/strict";
import { test } from "node:test";

import { templatesOf } from "../lib/openapi-paths.ts";
import type { PathCall } from "../lib/openapi-paths.ts";

/** A call to `path`. `proven` are the places that a link leads to, counted as a person counts them: the first part is 1. */
const to = (path: string, ...proven: number[]): PathCall => ({
  segments: path.split("/").map(decodeURIComponent),
  proven,
  isList: false,
});
const listAt = (path: string): PathCall => ({ ...to(path), isList: true });
const templates = (
  calls: PathCall[],
  given: string[] = [],
  fields: string[] = []
) => templatesOf(calls, { given: new Set(given), fields: new Set(fields) });
const pathsOf = (...asked: Parameters<typeof templates>): string[] =>
  templates(...asked).map(({ path }) => path);
const doubtsOf = (...asked: Parameters<typeof templates>): number[][] =>
  templates(...asked).map(({ doubts }) => doubts);

const UUID = "3f0c2a5e-8d41-4b7a-9c66-1e2d3c4b5a69";

// ---------- what is a value for sure ----------

for (const [what, id] of [
  ["a number", "42"],
  ["a long number", "900000000001"],
  ["a UUID", UUID],
  ["an opaque id", "cm4x8k2p90001"],
  ["the stand-in of a secret", "qadaddy-redacted-3"],
  ["the stand-in of a short secret", "(redacted 3)"],
] as const) {
  test(`${what} is a parameter without a doubt`, () => {
    const calls = [to(`/api/rooms/${id}/assets`)];

    assert.deepEqual(pathsOf(calls), ["/api/rooms/{roomId}/assets"]);
    assert.deepEqual(doubtsOf(calls), [[]]);
  });
}

test("a plain word that a link leads to is a parameter without a doubt", () => {
  const calls = [to("/api/rooms/search", 3)];

  assert.deepEqual(pathsOf(calls), ["/api/rooms/{roomId}"]);
  assert.deepEqual(doubtsOf(calls), [[]]);
});

test("a plain word that names a record somewhere in the recording is a parameter without a doubt, behind a word that says what it is", () => {
  assert.deepEqual(
    pathsOf(
      [to("/api/users/grace"), to("/categories/boardroom")],
      ["grace", "boardroom"]
    ),
    ["/api/users/{userId}", "/categories/{categoryId}"]
  );
  assert.deepEqual(doubtsOf([to("/categories/boardroom")], ["boardroom"]), [
    [],
  ]);
});

test("a record that is named like a collection, as in a menu, does not turn the collection into a parameter", () => {
  assert.deepEqual(
    pathsOf([to("/api/rooms/42"), to("/api/v1/assets")], ["rooms", "assets"]),
    ["/api/rooms/{roomId}", "/api/v1/assets"]
  );
});

// ---------- what is fixed ----------

test("parts made of ordinary words stay, also with a version, an ending and a slash at the end", () => {
  const paths = [
    "/",
    "/api/v1/rooms/",
    "/api/sign-in/email",
    "/api/getUserProfile",
    "/api/rooms.json",
  ];

  assert.deepEqual(pathsOf(paths.map((path) => to(path))), paths);
});

test("a fixed word and an id at one place are two paths", () => {
  assert.deepEqual(pathsOf([to("/rooms/new"), to("/rooms/42")]), [
    "/rooms/new",
    "/rooms/{roomId}",
  ]);
});

// The list of ordinary words lacks many a word that an API is about. Without a proof, two collections would become one path.

test("an unusual word is fixed when an id follows it and no noun stands before it, in every call", () => {
  assert.deepEqual(
    pathsOf([
      to("/api/doctors"),
      to("/api/doctors/42"),
      to("/api/hospitals/7/nurses/8"),
      to("/api/clocks/new"),
      to("/api/clocks/oak", 3),
    ]),
    [
      "/api/doctors",
      "/api/doctors/{doctorId}",
      "/api/hospitals/{hospitalId}/nurses/{nurseId}",
      "/api/clocks/new",
      "/api/clocks/{clockId}",
    ]
  );
});

test("an unusual word is fixed when its answer is a list and no noun stands before it", () => {
  assert.deepEqual(pathsOf([listAt("/api/doctors"), listAt("/api/flights")]), [
    "/api/doctors",
    "/api/flights",
  ]);
});

test("an unusual word is fixed when the fields of the API have it, so it is in the file anyway", () => {
  const fields = ["doctorId", "flight_number", "timeSheets"];

  assert.deepEqual(
    pathsOf(
      [
        to("/api/doctors"),
        to("/api/rooms/flight"),
        to("/api/time-sheets"),
        to("/api/nurses"),
      ],
      [],
      fields
    ),
    ["/api/doctors", "/api/rooms/flight", "/api/time-sheets", "/api/{id}"]
  );
});

test("a name behind a noun stays in doubt, whatever follows it and whatever its answer is", () => {
  const calls = [
    to("/users/anna/42"),
    listAt("/users/bob"),
    to("/users/carl22/7"),
  ];

  assert.deepEqual(pathsOf(calls), [
    "/users/{userId}/{userId2}",
    "/users/{userId}",
    "/users/{userId}/{userId2}",
  ]);
  assert.deepEqual(doubtsOf(calls), [[2], [2], [2]]);
});

test("a part with a digit or a sign is not fixed by what follows it", () => {
  assert.deepEqual(pathsOf([to("/api/anna22/42"), to("/api/a@b.test/42")]), [
    "/api/{id}/{id2}",
    "/api/{id}/{id2}",
  ]);
});

test("a proof that a word is a value counts more than one that it is fixed", () => {
  assert.deepEqual(
    pathsOf([to("/api/oak/42", 2), listAt("/api/oak")], [], ["oak"]),
    ["/api/{id}/{id2}", "/api/{id}"]
  );
});

// ---------- in doubt ----------

for (const [what, part] of [
  ["a name", "anna"],
  ["a name with a number", "room-42"],
  ["an email address", "anna@example.com"],
  ["a slash in a part", "a%2Fb"],
  ["quotes and a line end", "%22%E2%80%A8'"],
  ["braces", "%7BroomId%7D"],
  ["a word of another language", "raeume"],
] as const) {
  test(`${what} is in doubt, so it is a parameter and its place is told`, () => {
    const calls = [to(`/api/users/${part}/rooms`)];

    assert.deepEqual(pathsOf(calls), ["/api/users/{userId}/rooms"]);
    assert.deepEqual(doubtsOf(calls), [[3]]);
  });
}

test("what one call proves holds for the same part in all of them, in any order", () => {
  const calls = [to("/rooms/search", 2), to("/rooms/search"), to("/rooms/new")];
  const found = ["/rooms/{roomId}", "/rooms/{roomId}", "/rooms/new"];

  assert.deepEqual(pathsOf(calls), found);
  assert.deepEqual(pathsOf(calls.toReversed()), found.toReversed());
});

test("a part that one call leaves in doubt and another one proves is in no doubt", () => {
  assert.deepEqual(doubtsOf([to("/rooms/oak"), to("/rooms/oak", 2)]), [[], []]);
});

// ---------- names ----------

test("two ids in one path have the names of what stands before each", () => {
  assert.deepEqual(pathsOf([to(`/rooms/42/meeting-assets/${UUID}`)]), [
    "/rooms/{roomId}/meeting-assets/{meetingAssetId}",
  ]);
});

test("two parameters that would get one name are told apart", () => {
  assert.deepEqual(
    pathsOf([to("/rooms/1/2"), to("/rooms/1/rooms/2/rooms/3")]),
    [
      "/rooms/{roomId}/{roomId2}",
      "/rooms/{roomId}/rooms/{roomId2}/rooms/{roomId3}",
    ]
  );
});

test("an id behind nothing that names it is just an id", () => {
  assert.deepEqual(pathsOf([to("/42"), to("/api/43")]), ["/{id}", "/api/{id}"]);
});

test("the name of each parameter is told by its place", () => {
  assert.deepEqual(templates([to("/rooms/42/assets/7")])[0]?.parameters, [
    undefined,
    undefined,
    "roomId",
    undefined,
    "assetId",
  ]);
});

// ---------- the name of a program file on the server ----------

test("the name of a program file at the end of a path is fixed, so two files are two paths", () => {
  const calls = [
    to("/session_checker.php"),
    to("/aJaxsearchflashjob.php"),
    to("/aJaxupdate_objectcounts.php"),
    to("/api/search-jobs.aspx"),
    to("/api/report.cgi"),
  ];

  assert.deepEqual(pathsOf(calls), [
    "/session_checker.php",
    "/aJaxsearchflashjob.php",
    "/aJaxupdate_objectcounts.php",
    "/api/search-jobs.aspx",
    "/api/report.cgi",
  ]);
  assert.deepEqual(doubtsOf(calls), [[], [], [], [], []]);
});

for (const [what, call, path] of [
  ["a link leads to", to("/flashjobs.php", 1), "/{id}"],
  ["has a digit in its name", to("/files/a1b2c3.php"), "/files/{fileId}"],
  ["has no letters before its ending", to("/files/_.php"), "/files/{fileId}"],
  [
    "is not at the end of the path",
    to("/jobs.php/feed/42"),
    "/{id}/feed/{feedId}",
  ],
  [
    "has an ending of no program",
    to("/files/flashjobs.txt"),
    "/files/{fileId}",
  ],
] as const) {
  test(`the name of a file that ${what} stays a parameter`, () => {
    assert.deepEqual(pathsOf([call]), [path]);
  });
}

test("a program file that a record names, behind a word that says what it is, stays a parameter", () => {
  assert.deepEqual(pathsOf([to("/scripts/search.php")], ["search.php"]), [
    "/scripts/{scriptId}",
  ]);
});

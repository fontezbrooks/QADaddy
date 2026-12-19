// `qadaddy ci`: the addresses of the recordings. A test counts its addresses from BASE_URL, and the first one of the API test is another than
// the first one of the browser test. On GitHub each address has one name.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import type { Entry } from "../../extension/lib/types.ts";
import {
  API,
  SITE,
  at,
  click,
  open,
  recordingOf,
} from "../../extension/test/browser-recordings.ts";
import { harEntry } from "../../extension/test/helpers.ts";
import { NO_YAML } from "./actions.ts";
import {
  FILE,
  harOf,
  makeRepository,
  readOf,
  variablesOf,
} from "./repository.ts";
import { cli } from "./tool.ts";

test(
  "a page whose API is at another address: each job gets the address that its test means",
  { skip: NO_YAML },
  async () => {
    const entry = {
      ...harEntry({ method: "POST", url: `${API}/rooms` }),
      startedDateTime: at(5),
    };
    const withOrigin = {
      ...entry,
      request: { ...entry.request, headers: [{ name: "Origin", value: SITE }] },
    };
    for (const [entries, page] of [
      [[withOrigin], "BASE_URL_2"],
      [[entry], "BASE_URL_2"],
    ] satisfies [Entry[], string][]) {
      const folder = makeRepository({
        "a.har.json": harOf(
          recordingOf(entries, [open(1), click(4.9, "Create")])
        ),
      });

      const { stdout } = await cli(["ci", "a.har.json"], { cwd: folder });

      assert.equal(
        variablesOf(folder, "api").BASE_URL,
        "$".concat("{{ vars.BASE_URL }}")
      );
      assert.deepEqual(variablesOf(folder, "browser"), {
        BASE_URL: `\${{ vars.${page} }}`,
        BASE_URL_2: "$".concat("{{ vars.BASE_URL }}"),
      });
      assert.match(
        stdout,
        /^ {2}Variable BASE_URL .*recorded as https:\/\/api\.test/mu
      );
      assert.match(
        stdout,
        /^ {2}Variable BASE_URL_2 .*recorded as http:\/\/localhost:3000/mu
      );
    }
  }
);

test("recordings from two addresses read one variable, and the list names both", async () => {
  const folder = makeRepository({
    "a.har.json": readOf("http://localhost:3000/a"),
    "b.har.json": readOf("https://api.test/b"),
  });

  const { stdout } = await cli(["ci", "a.har.json", "b.har.json"], {
    cwd: folder,
  });

  assert.match(
    stdout,
    /^ {2}Variable BASE_URL .*recorded as http:\/\/localhost:3000 and https:\/\/api\.test/mu
  );
  assert.doesNotMatch(stdout, /BASE_URL_2/u);
});

/** A recording of a page that calls its API at another address. */
const twoAddresses = (): string =>
  harOf(
    recordingOf(
      [
        {
          ...harEntry({ method: "GET", url: `${API}/rooms` }),
          startedDateTime: at(5),
        },
        {
          ...harEntry({ method: "GET", url: `${SITE}/me` }),
          startedDateTime: at(6),
        },
      ],
      [open(1), click(4.9, "Rooms")]
    )
  );

test("an address that would need two names, because another recording counts from it: nothing is written, and both files are named", async () => {
  const folder = makeRepository({
    "a.har.json": twoAddresses(),
    "b.har.json": readOf(`${SITE}/me`),
  });

  const { code, stdout, stderr } = await cli(
    ["ci", "a.har.json", "b.har.json"],
    { cwd: folder }
  );

  assert.deepEqual([code, stdout], [2, ""]);
  assert.match(
    stderr,
    /^qadaddy: http:\/\/localhost:3000 is BASE_URL_2 for a\.har\.json and BASE_URL for b\.har\.json, .*\n$/u
  );
  assert.equal(existsSync(path.join(folder, FILE)), false);
});

test("a browser test whose page would get the address of another recording's page: nothing is written, and both files are named", async () => {
  const other = "http://localhost:4000";
  const folder = makeRepository({
    "a.har.json": twoAddresses(),
    "b.har.json": harOf(
      recordingOf(
        [
          {
            ...harEntry({ method: "GET", url: `${other}/rooms` }),
            startedDateTime: at(5),
          },
        ],
        [
          { ...open(1), page: `${other}/` },
          { ...click(4.9, "Rooms"), page: `${other}/` },
        ]
      )
    ),
  });

  const alone = await cli(["ci", "b.har.json"], {
    cwd: makeRepository({
      "b.har.json": readFileSync(path.join(folder, "b.har.json"), "utf-8"),
    }),
  });
  const { code, stdout, stderr } = await cli(
    ["ci", "a.har.json", "b.har.json"],
    { cwd: folder }
  );

  assert.match(alone.stdout, /Browser test: b\.har\.json/u);
  assert.deepEqual([code, stdout], [2, ""]);
  assert.match(
    stderr,
    /^qadaddy: BASE_URL of the browser test is BASE_URL_2 for a\.har\.json and BASE_URL for b\.har\.json, .*\n$/u
  );
  assert.equal(existsSync(path.join(folder, FILE)), false);
});

test("two recordings with the same two addresses in the same order share their names", async () => {
  const folder = makeRepository({
    "a.har.json": twoAddresses(),
    "b.har.json": twoAddresses(),
  });

  const { code, stdout } = await cli(["ci", "a.har.json", "b.har.json"], {
    cwd: folder,
  });

  assert.equal(code, 0);
  assert.equal(stdout.match(/^ {2}Variable /gmu)?.length, 2);
});

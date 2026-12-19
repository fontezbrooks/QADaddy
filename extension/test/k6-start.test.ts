// How the load test starts: how many users it has and for how long, when it fails, and the lock against the wrong site.

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { failureOf, get, harEntry, messageOf } from "./helpers.ts";
import {
  CLEAN_UP,
  SECRETS,
  SHOP,
  loadScript,
  serve,
  stopSites,
} from "./k6-shared.ts";
import { play } from "./k6-stand-in.ts";
import { call } from "./unique-shared.ts";

afterEach(stopSites);

const ONE = loadScript([call(1, "GET", "/a")]);
const LOCAL = { BASE_URL: "http://localhost:3000" };
const optionsOf = async (
  script: string,
  env: Record<string, string> = {}
): Promise<Record<string, unknown>> => {
  const { options } = await play(script, {
    env: { ...LOCAL, ...env },
    rounds: 0,
  });
  return options;
};
/** Why the script does not start, or "" when it does. */
const refusalOf = async (
  script: string,
  env: Record<string, string>
): Promise<string> => {
  const failure = await failureOf(play(script, { env, rounds: 0 }));
  return failure === null ? "" : messageOf(failure);
};

// ---------- the size and the limits ----------

test("it starts 5 users for 30 seconds when nothing else is set, also when a variable is empty", async () => {
  for (const env of [{}, { QADADDY_LOAD_USERS: "", QADADDY_LOAD_TIME: "" }]) {
    const rounds = get(await optionsOf(ONE, env), "scenarios", "rounds");

    assert.deepEqual(
      [get(rounds, "executor"), get(rounds, "vus"), get(rounds, "duration")],
      ["constant-vus", 5, "30s"]
    );
  }
});

test("the users, the time and the limit are set with variables", async () => {
  const options = await optionsOf(ONE, {
    QADADDY_LOAD_USERS: "50",
    QADADDY_LOAD_TIME: "1m30s",
    QADADDY_LOAD_LIMIT: "500ms",
  });

  const rounds = get(options, "scenarios", "rounds");
  assert.deepEqual(
    [get(rounds, "vus"), get(rounds, "duration")],
    [50, "1m30s"]
  );
  assert.deepEqual(get(options, "thresholds", "http_req_duration"), [
    "p(99)<500",
  ]);
});

for (const [name, values] of [
  ["QADADDY_LOAD_USERS", ["0", "-1", "1.5", "ten", "5 "]],
  ["QADADDY_LOAD_TIME", ["30", "2 minutes", "-5s", "m"]],
  ["QADADDY_LOAD_LIMIT", ["3", "fast", "2m", "s"]],
] satisfies [string, string[]][]) {
  test(`a wrong ${name} is refused by its name before anything is sent`, async () => {
    for (const value of values) {
      assert.match(
        await refusalOf(ONE, { ...LOCAL, [name]: value }),
        new RegExp(`^${name} must be `, "u"),
        value
      );
    }
  });
}

test("the test fails when 99% of the calls are not faster than 3 seconds, when more than 1% of the checks fail, or when no round passes", async () => {
  const { thresholds } = await optionsOf(ONE);

  assert.deepEqual(thresholds, {
    http_req_duration: ["p(99)<3000"],
    checks: ["rate>=0.99"],
    rounds_passed: ["rate>0"],
    "http_req_duration{name:1. GET /a}": [],
  });
});

const graceOf = async (cleanUp: number[]): Promise<unknown> =>
  get(
    await optionsOf(loadScript(SHOP, { cleanUp }), SECRETS),
    "scenarios",
    "rounds",
    "gracefulStop"
  );

test("with a clean-up, the last round has 30 seconds for each call before k6 cuts it off", async () => {
  assert.equal(await graceOf(CLEAN_UP), "240s");
  assert.equal(await graceOf([]), "30s");
});

test("a missing password is named before anything is sent", async () => {
  assert.match(
    await refusalOf(loadScript(SHOP), LOCAL),
    /^Set the QADADDY_PASSWORD environment variable/u
  );
});

// ---------- the lock ----------

const TWO_HOSTS = loadScript([
  call(1, "GET", "/a"),
  harEntry({ url: "https://other.example.com/b", second: 2 }),
]);

for (const address of [
  "http://localhost:3000",
  "http://LOCALHOST",
  "http://127.0.0.1:8080",
  "http://[::1]:3000",
  "https://localhost/app",
]) {
  test(`${address} is this computer, so no host has to be named`, async () => {
    assert.equal(await refusalOf(ONE, { BASE_URL: address }), "");
  });
}

for (const [address, host] of [
  ["https://test.example.com", "test.example.com"],
  ["http://localhost.example.com", "localhost.example.com"],
  ["http://127.0.0.1.example.com:3000", "127.0.0.1.example.com"],
  ["http://192.168.1.10", "192.168.1.10"],
  ["http://0.0.0.0:3000", "0.0.0.0"],
  ["http://[::2]:3000", "[::2]"],
] satisfies [string, string][]) {
  test(`${address} is refused until its host is named, and the message says why`, async () => {
    const refusal = await refusalOf(ONE, { BASE_URL: address });

    assert.ok(refusal.includes(`would go to ${host},`), refusal);
    assert.match(refusal, /^Nothing was sent\. .*QADADDY_LOAD_HOST/su);
    assert.notEqual(
      await refusalOf(ONE, {
        BASE_URL: address,
        QADADDY_LOAD_HOST: "example.com",
      }),
      ""
    );
    assert.equal(
      await refusalOf(ONE, { BASE_URL: address, QADADDY_LOAD_HOST: host }),
      ""
    );
  });
}

test("without BASE_URL the recorded address counts", async () => {
  assert.match(await refusalOf(ONE, {}), /would go to api\.test,/u);
  assert.equal(await refusalOf(ONE, { QADADDY_LOAD_HOST: "api.test" }), "");
});

test("a host can be named in capital letters and with its port, and then only that port counts", async () => {
  const address = { BASE_URL: "https://Test.example.com:8443" };
  const refused = (name: string): Promise<string> =>
    refusalOf(ONE, { ...address, QADADDY_LOAD_HOST: name });

  assert.equal(await refused("TEST.example.com"), "");
  assert.equal(await refused("test.example.com:8443"), "");
  assert.notEqual(await refused("test.example.com:9000"), "");
});

test("with two hosts each one must be named, and only the missing one is asked for", async () => {
  assert.match(
    await refusalOf(TWO_HOSTS, {}),
    /would go to api\.test and other\.example\.com,/u
  );
  assert.match(
    await refusalOf(TWO_HOSTS, { QADADDY_LOAD_HOST: "api.test" }),
    /would go to other\.example\.com,/u
  );
  assert.match(
    await refusalOf(TWO_HOSTS, LOCAL),
    /would go to other\.example\.com,/u
  );
  assert.equal(
    await refusalOf(TWO_HOSTS, {
      QADADDY_LOAD_HOST: "api.test, other.example.com",
    }),
    ""
  );
});

test("an address that can be read in two ways is refused, and it is not repeated, because it can hold a password", async () => {
  for (const address of [
    "http://localhost@evil.example.com",
    "http://localhost:marker@evil.example.com",
    String.raw`http://evil.example.com\@localhost`,
    "http://localhost#@evil.example.com",
    "http://localhost?x",
    "http://local%68ost",
    "ftp://localhost",
    "localhost:3000",
    " http://localhost",
    "http://",
  ]) {
    const refusal = await refusalOf(ONE, {
      BASE_URL: address,
      QADADDY_LOAD_HOST: "evil.example.com,localhost",
    });

    assert.match(refusal, /^BASE_URL is not an address/u, address);
    assert.doesNotMatch(refusal, /marker|evil/u);
  }
});

test("the address of a page that is only named in the Origin header is not asked for, because nothing is sent to it", async () => {
  const script = loadScript([
    call(1, "POST", "/a", {
      headers: { Origin: "https://page.example.com" },
      body: {},
    }),
  ]);

  assert.equal(await refusalOf(script, LOCAL), "");
});

test("the lock holds before the first call: a site that is not named gets nothing", async () => {
  let count = 0;
  const base = await serve(() => {
    count += 1;
    return { status: 200 };
  });
  const script = loadScript([
    call(1, "GET", "/a"),
    harEntry({ url: "https://other.example.com/b", second: 2 }),
  ]);

  await failureOf(play(script, { env: { BASE_URL: base } }));

  assert.equal(count, 0);
});

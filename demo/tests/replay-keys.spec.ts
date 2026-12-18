// The two scripts against the built site: API keys, a shared room, and a Server Action between the calls.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { test, before, after } from "node:test";

import { correlate } from "../../extension/lib/correlate.ts";
import type { Step } from "../../extension/lib/types.ts";
import {
  get,
  isDemoWrite,
  itemAt,
  loadActionSteps,
  loadApiKeySteps,
  loadKeyOnlySteps,
  loadShareSteps,
  parse,
  recordedKey as keyInRecording,
  responseId,
  stringOf as textOf,
  there,
} from "../../extension/test/helpers.ts";
import { itemOf, itemsOf } from "./reading.ts";
import type { Item } from "./reading.ts";
import {
  run,
  RUNS,
  DEMO_USER,
  recordedIds,
  post,
  cleanEnv,
  languages,
  PASSWORD_ONLY,
} from "./replay-shared.ts";
import { build, start } from "./site.ts";
import type { Site } from "./site.ts";

let dir: string;
let app: Site;

before(async () => {
  dir = mkdtempSync(nodePath.join(tmpdir(), "qadaddy-replay-"));
  if (!process.env.SKIP_BUILD) {
    build();
  }
  app = await start(nodePath.join(dir, "replay.db"), {
    AUTH_RATE_LIMIT: "off",
  });
});

after(async () => {
  await app?.stop();
  rmSync(dir, { recursive: true, force: true });
});

/** Signs the demo user in and returns the session as a Cookie header value. */
const signIn = async (): Promise<string> => {
  const response = await post(app.base, "/sign-in/email", DEMO_USER);
  assert.equal(
    response.status,
    200,
    `sign-in failed: ${await response.text()}`
  );
  return response.headers
    .getSetCookie()
    .map((line) => line.split(";")[0])
    .join("; ");
};

const getData = async (path: string, cookie: string): Promise<unknown> =>
  get(
    await (
      await fetch(app.base + path, { headers: { Cookie: cookie } })
    ).json(),
    "data"
  );

const serverState = async (
  cookie: string
): Promise<{ assets: Item[]; rooms: Item[] }> => ({
  assets: itemsOf(await getData("/api/assets", cookie)),
  rooms: itemsOf(await getData("/api/rooms", cookie)),
});
const scriptEnv = (cookie: string): NodeJS.ProcessEnv => ({
  ...cleanEnv,
  BASE_URL: app.base,
  QADADDY_COOKIE: cookie,
});

/**
 * `env` gets the cookie of the session the server state is read with, for a script that uses that session.
 * `recorded` holds the ids of the recording the script was made from.
 * `moreIds` checks what else a run left in its new room and returns the ids of it.
 */
const checkTwoRuns = async (
  command: string,
  script: string,
  env: (
    cookie: string
  ) => NodeJS.ProcessEnv | Promise<NodeJS.ProcessEnv> = scriptEnv,
  recorded = recordedIds,
  moreIds: (room: Item, cookie: string) => Promise<string[]> = () =>
    Promise.resolve([])
): Promise<void> => {
  const cookie = await signIn();
  const created: string[] = [];
  for (let attempt = 1; attempt <= RUNS; attempt += 1) {
    const beforeRun = await serverState(cookie);
    await run(command, [script], { env: await env(cookie) });

    const afterRun = await serverState(cookie);
    const newAssets = afterRun.assets.slice(beforeRun.assets.length);
    const newRooms = afterRun.rooms.slice(beforeRun.rooms.length);
    assert.equal(newAssets.length, 1, "each run creates exactly one clock");
    assert.equal(newRooms.length, 1, "each run creates exactly one room");
    const [asset, room] = [itemAt(newAssets, 0), itemAt(newRooms, 0)];
    assert.deepEqual(
      room.assetIds,
      [asset.id],
      "the new clock is in the new room"
    );
    created.push(asset.id, room.id, ...(await moreIds(room, cookie)));
  }
  assert.ok(created.length >= RUNS * 2);
  assert.equal(
    new Set(created).size,
    created.length,
    "every run got fresh ids"
  );
  for (const id of created) {
    assert.ok(!recorded.includes(id), "no recorded id was reused");
  }
};

const writeScript = (name: string, text: string): string => {
  const script = nodePath.join(dir, name);
  writeFileSync(script, text);
  return script;
};

// ---------- the whole chain, sign-in included ----------

// Only QADADDY_PASSWORD: no QADADDY_COOKIE, no QADADDY_EMAIL, no QADADDY_X_CSRF_TOKEN. The recorded session was signed out before the fixture was written.
const chainEnv = (
  extra: NodeJS.ProcessEnv = PASSWORD_ONLY,
  base = app.base
): NodeJS.ProcessEnv => ({ ...cleanEnv, BASE_URL: base, ...extra });

// ---------- API keys ----------

//
// The page creates a key, then makes its calls with the key in X-Api-Key and no cookie.

const keyChain = loadApiKeySteps();
const keyChainLinks = correlate(keyChain).links;
const keyOnly = loadKeyOnlySteps();
const keyOnlyLinks = correlate(keyOnly).links;
const keyChainIds = keyChain.filter(isDemoWrite).slice(0, 2).map(responseId);
const recordedKey = keyInRecording();
const ANY_KEY = /[0-9a-f]{64}/u;

const listKeys = async (cookie: string): Promise<Item[]> =>
  itemsOf(
    get(
      await (
        await fetch(`${app.base}/api/auth/api-key/list`, {
          headers: { Cookie: cookie },
        })
      ).json(),
      "apiKeys"
    )
  );

const createKey = async (cookie: string): Promise<Item & { key: string }> => {
  const response = await post(
    app.base,
    "/api-key/create",
    { name: "Replay test" },
    { Cookie: cookie }
  );
  const text = await response.text();
  assert.equal(response.status, 200, `no API key: ${text}`);
  const created = itemOf(parse(text));
  return { ...created, key: textOf(created.key, "the key") };
};

// Only the key: no QADADDY_COOKIE, no QADADDY_PASSWORD, no QADADDY_X_CSRF_TOKEN.
const keyEnv = (key?: string): NodeJS.ProcessEnv => ({
  ...cleanEnv,
  BASE_URL: app.base,
  ...(key === undefined ? {} : { QADADDY_X_API_KEY: key }),
});

test("the recorded API key was revoked before the fixture was written", async () => {
  const response = await fetch(`${app.base}/api/assets`, {
    headers: { "X-Api-Key": recordedKey },
  });

  assert.equal(response.status, 401);
});

for (const [language, command, file, generate, needs] of languages) {
  const wholeScript = () =>
    writeScript(`key-chain-${file}`, generate(keyChain, keyChainLinks));
  const keyOnlyScript = () =>
    writeScript(`key-only-${file}`, generate(keyOnly, keyOnlyLinks));

  test(
    `${language}: the chain that creates an API key and then uses it runs twice with only QADADDY_PASSWORD set`,
    { skip: needs },
    async () => {
      const text = generate(keyChain, keyChainLinks);
      const cookie = await signIn();
      const keysBefore = await listKeys(cookie);

      assert.doesNotMatch(
        text,
        /\bQADADDY_COOKIE\b|QADADDY_X_API_KEY|QADADDY_X_CSRF_TOKEN|demo-password|session_token/u
      );
      assert.ok(
        !text.includes(recordedKey),
        "the recorded key is not in the script"
      );
      await checkTwoRuns(command, wholeScript(), () => chainEnv(), keyChainIds);
      const newKeys = (await listKeys(cookie)).filter(
        ({ id }) => !keysBefore.some((key) => key.id === id)
      );
      assert.equal(newKeys.length, RUNS, "each run created its own key");
    }
  );

  test(
    `${language}: the chain that creates an API key prints neither the key nor the sign-in response`,
    { skip: needs },
    async () => {
      const { stdout, stderr } = await run(command, [wholeScript()], {
        env: chainEnv(),
      });

      assert.doesNotMatch(stdout + stderr, /"token"|session_token|"key"/u);
      assert.doesNotMatch(stdout + stderr, ANY_KEY);
      assert.match(stdout, /Lobby clock|Boardroom/u, "the other responses are");
    }
  );

  test(
    `${language}: the calls recorded with the key run twice with only QADADDY_X_API_KEY set, and keep no cookies`,
    { skip: needs },
    async () => {
      const text = generate(keyOnly, keyOnlyLinks);

      assert.doesNotMatch(
        text,
        /\bQADADDY_COOKIE\b|\bJAR|[Cc]ookie|QADADDY_PASSWORD|QADADDY_X_CSRF_TOKEN/u
      );
      assert.ok(
        !text.includes(recordedKey),
        "the recorded key is not in the script"
      );
      await checkTwoRuns(
        command,
        keyOnlyScript(),
        async (cookie) => keyEnv((await createKey(cookie)).key),
        keyChainIds
      );
    }
  );

  test(
    `${language}: the script that reads QADADDY_X_API_KEY does not print the key`,
    { skip: needs },
    async () => {
      const { key } = await createKey(await signIn());

      const { stdout, stderr } = await run(command, [keyOnlyScript()], {
        env: keyEnv(key),
      });

      assert.ok(!(stdout + stderr).includes(key));
      assert.match(stdout, /Lobby clock|Boardroom/u);
    }
  );

  test(
    `${language}: without QADADDY_X_API_KEY the script asks for it; with a revoked, an unknown or the recorded key it stops with 401`,
    { skip: needs },
    async () => {
      const cookie = await signIn();
      const revoked = await createKey(cookie);
      assert.equal(
        (
          await post(
            app.base,
            "/api-key/delete",
            { keyId: revoked.id },
            { Cookie: cookie }
          )
        ).status,
        200
      );
      const beforeRun = await serverState(cookie);

      await assert.rejects(
        run(command, [keyOnlyScript()], { env: keyEnv() }),
        /QADADDY_X_API_KEY/u
      );
      for (const key of [revoked.key, "f".repeat(64), recordedKey]) {
        await assert.rejects(
          run(command, [keyOnlyScript()], { env: keyEnv(key) }),
          /401|unknown or revoked/u
        );
      }
      assert.deepEqual(
        await serverState(cookie),
        beforeRun,
        "nothing was created"
      );
    }
  );
}

// ---------- sharing a room: four ids deep ----------

//
// The invite's id comes from a call that needed the room's id, and two more calls then need both.

const shareChain = loadShareSteps();
const shareLinks = correlate(shareChain).links;
const isInvitePath = (step: Step): boolean =>
  /\/invites(?:\/|$)/u.test(new URL(step.url).pathname);
const isInviteCreate = (step: Step): boolean =>
  step.method === "POST" && isInvitePath(step);
const isRevoke = (step: Step): boolean =>
  step.method === "DELETE" && isInvitePath(step);
// Asset, room, invite, then the read that uses the invite's id: the recording as if it had stopped before the revoke.
const shareUntilRead = shareChain.slice(0, shareChain.findIndex(isRevoke));
const recordedInviteId = responseId(
  there(shareChain.find(isInviteCreate), "the call that makes the invite")
);
const shareIds = [
  ...shareChain.filter(isDemoWrite).slice(0, 2).map(responseId),
  recordedInviteId,
];
const invitesOf = async (room: Item, cookie: string): Promise<Item[]> =>
  itemsOf(await getData(`/api/rooms/${room.id}/invites`, cookie));

for (const [language, command, file, generate, needs] of languages) {
  test(
    `${language}: the chain four ids deep (clock, room, invite, read the invite) runs twice with only QADADDY_PASSWORD set, with fresh ids at every hop`,
    { skip: needs },
    async () => {
      const text = generate(shareUntilRead, correlate(shareUntilRead).links);
      const oneNewInvite = async (
        room: Item,
        cookie: string
      ): Promise<string[]> => {
        const invites = await invitesOf(room, cookie);
        assert.equal(
          invites.length,
          1,
          "each run made one invite, in the room it had just made"
        );
        return [itemAt(invites, 0).id];
      };

      assert.ok(
        shareUntilRead.at(-1)?.method === "GET" &&
          shareUntilRead.some((step) =>
            step.url.endsWith(`/invites/${recordedInviteId}`)
          ),
        "the invite is read by its id"
      );
      assert.doesNotMatch(
        text,
        /\bQADADDY_COOKIE\b|QADADDY_X_CSRF_TOKEN|demo-password|session_token/u
      );
      assert.ok(
        !text.includes(recordedInviteId),
        "the recorded invite id is not in the script"
      );
      await checkTwoRuns(
        command,
        writeScript(`share-read-${file}`, text),
        () => chainEnv(),
        shareIds,
        oneNewInvite
      );
    }
  );

  test(
    `${language}: the whole share chain, revoke included, runs twice and each run revokes its own invite`,
    { skip: needs },
    async () => {
      const noInviteLeft = async (
        room: Item,
        cookie: string
      ): Promise<string[]> => {
        assert.deepEqual(
          await invitesOf(room, cookie),
          [],
          "the invite the run made is revoked"
        );
        return [];
      };

      await checkTwoRuns(
        command,
        writeScript(`share-${file}`, generate(shareChain, shareLinks)),
        () => chainEnv(),
        shareIds,
        noInviteLeft
      );
    }
  );

  test(
    `${language}: without the link for the invite id the script sends the recorded one and stops with 404`,
    { skip: needs },
    async () => {
      const withoutInviteLink = shareLinks.filter(
        ({ value }) => value !== recordedInviteId
      );

      await assert.rejects(
        run(
          command,
          [
            writeScript(
              `share-unlinked-${file}`,
              generate(shareChain, withoutInviteLink)
            ),
          ],
          { env: chainEnv() }
        ),
        /404|Invite not found/u
      );
    }
  );
}

// ---------- a Server Action between the JSON calls ----------

//
// Renaming the room is a Server Action: a POST to the page with an id made by the build. The
// scripts leave it out, so a run makes its clock and its room, and adds the clock, as recorded.

const actionChain = loadActionSteps();
const actionLinks = correlate(actionChain).links;
const actionAt = actionChain.findIndex((step) =>
  step.headers.some(({ name }) => name.toLowerCase() === "next-action")
);
const actionIds = actionChain
  .filter((step) => isDemoWrite(step) && !step.leftOut)
  .slice(0, 2)
  .map(responseId);
const LEFT_OUT = new RegExp(
  `${actionAt + 1}\\. Left out: POST / \\(Next\\.js Server Action`,
  "u"
);

for (const [language, command, file, generate, needs] of languages) {
  const script = () =>
    writeScript(`action-${file}`, generate(actionChain, actionLinks));

  test(
    `${language}: the JSON calls around a Server Action run twice with only QADADDY_PASSWORD set, and the action is left out`,
    { skip: needs },
    async () => {
      const text = generate(actionChain, actionLinks);
      const notRenamed = (room: Item): Promise<string[]> => {
        assert.equal(
          room.name,
          "Boardroom",
          "no run renamed its room: the rename was the Server Action"
        );
        return Promise.resolve([]);
      };

      assert.ok(
        actionChain.findIndex(
          (step) => step.method === "POST" && step.url.endsWith("/api/rooms")
        ) < actionAt,
        "the room is made before the action"
      );
      assert.ok(
        actionChain.findLastIndex(isDemoWrite) > actionAt,
        "and the clock is added to it after the action"
      );
      assert.match(text, LEFT_OUT);
      assert.doesNotMatch(
        text,
        /\bQADADDY_COOKIE\b|QADADDY_X_CSRF_TOKEN|demo-password|session_token|[Nn]ext-[Aa]ction|Main boardroom/u
      );
      await checkTwoRuns(
        command,
        script(),
        () => chainEnv(),
        actionIds,
        notRenamed
      );
    }
  );

  test(
    `${language}: the script says which steps it left out while it runs, and still prints its result`,
    { skip: needs },
    async () => {
      const { stdout, stderr } = await run(command, [script()], {
        env: chainEnv(),
      });

      assert.match(stderr, LEFT_OUT);
      assert.equal(
        stderr.match(/Left out: GET \/\?_rsc=/gu)?.length,
        2,
        "the two page fetches after the sign-in are named too"
      );
      assert.match(stdout, /Boardroom/u);
      assert.doesNotMatch(
        stdout + stderr,
        /Main boardroom|"token"|session_token/u
      );
    }
  );
}

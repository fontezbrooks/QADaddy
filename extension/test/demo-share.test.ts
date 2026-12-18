// The links and the scripts of the fixture recorded on demo/ after a room could be shared. Pure: no server needed. What the fixture
// holds is checked in fixtures.test.ts.
// The end-to-end replay of this fixture is demo/tests/replay.spec.mjs.

import assert from "node:assert/strict";
import { test } from "node:test";

import { generateBash, generateTypeScript } from "../lib/codegen.ts";
import { correlate } from "../lib/correlate.ts";
import type { Step } from "../lib/types.ts";
import { itemAt, loadShareSteps, responseId } from "./helpers.ts";

const UUID = "[0-9a-f-]{36}";
const CALLS = {
  createAsset: ["POST", /^\/api\/assets$/u],
  createRoom: ["POST", /^\/api\/rooms$/u],
  addAsset: ["POST", new RegExp(`^/api/rooms/${UUID}/assets$`, "u")],
  createInvite: ["POST", new RegExp(`^/api/rooms/${UUID}/invites$`, "u")],
  readInvite: ["GET", new RegExp(`^/api/rooms/${UUID}/invites/${UUID}$`, "u")],
  revokeInvite: [
    "DELETE",
    new RegExp(`^/api/rooms/${UUID}/invites/${UUID}$`, "u"),
  ],
} satisfies Record<string, [method: string, path: RegExp]>;

const steps = loadShareSteps();
const pathOf = (step: Step): string => new URL(step.url).pathname;
/** The position of each of the six calls of the chain among the recorded steps. */
const positionOf = (name: keyof typeof CALLS): number => {
  const [method, path] = CALLS[name];
  const found = steps.flatMap((step, index) =>
    step.method === method && path.test(pathOf(step)) ? [index] : []
  );
  assert.equal(found.length, 1, `the recording makes the ${name} call once`);
  return itemAt(found, 0);
};
const at = {
  createAsset: positionOf("createAsset"),
  createRoom: positionOf("createRoom"),
  addAsset: positionOf("addAsset"),
  createInvite: positionOf("createInvite"),
  readInvite: positionOf("readInvite"),
  revokeInvite: positionOf("revokeInvite"),
};
const idAt = (index: number): string => responseId(itemAt(steps, index));
const [assetId, roomId, inviteId] = [
  idAt(at.createAsset),
  idAt(at.createRoom),
  idAt(at.createInvite),
];

test("correlation on the share recording links every id to the call that made it, the invite id included", () => {
  const { links, unlinked } = correlate(steps);
  const idLinks = links.filter(({ where }) => where !== "header");
  const sources: Record<string, number> = {
    [assetId]: at.createAsset,
    [roomId]: at.createRoom,
    [inviteId]: at.createInvite,
  };

  assert.deepEqual(unlinked, []);
  assert.deepEqual(
    [...new Set(idLinks.map(({ value }) => value))].toSorted(),
    [assetId, roomId, inviteId].toSorted()
  );
  for (const link of idLinks) {
    assert.deepEqual(
      [link.fromStep, link.fromPath],
      [sources[link.value], ["data", "id"]],
      `${link.value} in step ${link.toStep}`
    );
  }
  // The fourth hop: the invite id, itself made by a call that needed the room id, goes into two later paths.
  const inviteLinks = idLinks.filter(({ value }) => value === inviteId);
  assert.deepEqual(
    inviteLinks.map(({ toStep, where }) => [toStep, where]),
    [
      [at.readInvite, "path"],
      [at.revokeInvite, "path"],
    ]
  );
  for (const index of [at.createInvite, at.readInvite, at.revokeInvite]) {
    assert.ok(
      idLinks.some(
        ({ toStep, value, where }) =>
          toStep === index && value === roomId && where === "path"
      ),
      `step ${index} takes the room id`
    );
  }
});

test("scripts from the share recording hold none of the three recorded ids and ask only for QADADDY_PASSWORD", () => {
  const { links } = correlate(steps);
  const [bash, ts] = [
    generateBash(steps, links),
    generateTypeScript(steps, links),
  ];

  for (const script of [bash, ts]) {
    for (const id of [assetId, roomId, inviteId]) {
      assert.ok(!script.includes(id), `${id} is not in the script`);
    }
    assert.doesNotMatch(
      script,
      /QADADDY_X_CSRF_TOKEN|\bQADADDY_COOKIE\b|demo-password|session_token/u
    );
  }
  assert.deepEqual(bash.match(/^[A-Z_0-9]+(?==\$\{[A-Z_0-9]+:\?)/gmu), [
    "QADADDY_PASSWORD",
  ]);
  assert.deepEqual(ts.match(/missing\("[^"]+"\)/gu), [
    'missing("QADADDY_PASSWORD")',
  ]);
});

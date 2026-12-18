// The fixture recorded on demo/ after a room could be shared. Pure: no server needed.
// The end-to-end replay of this fixture is demo/tests/replay.spec.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { correlate } from '../lib/correlate.ts';
import { generateBash, generateTypeScript } from '../lib/codegen.ts';
import { isSignIn, loadShareSteps, responseId } from './helpers.ts';

const UUID = '[0-9a-f-]{36}';
const CALLS = {
  createAsset: ['POST', /^\/api\/assets$/],
  createRoom: ['POST', /^\/api\/rooms$/],
  addAsset: ['POST', new RegExp(`^/api/rooms/${UUID}/assets$`)],
  createInvite: ['POST', new RegExp(`^/api/rooms/${UUID}/invites$`)],
  readInvite: ['GET', new RegExp(`^/api/rooms/${UUID}/invites/${UUID}$`)],
  revokeInvite: ['DELETE', new RegExp(`^/api/rooms/${UUID}/invites/${UUID}$`)],
};

const steps = loadShareSteps();
const pathOf = (step) => new URL(step.url).pathname;
/** The position of each of the six calls of the chain among the recorded steps. */
const at = Object.fromEntries(Object.entries(CALLS).map(([name, [method, path]]) => {
  const found = steps.flatMap((step, index) => (step.method === method && path.test(pathOf(step)) ? [index] : []));
  assert.equal(found.length, 1, `the recording makes the ${name} call once`);
  return [name, found[0]];
}));
const [assetId, roomId, inviteId] = [at.createAsset, at.createRoom, at.createInvite].map((index) => responseId(steps[index]));

test('the share recording signs in, then makes its six calls in order, each needing an id from an earlier one', () => {
  assert.ok(isSignIn(steps[0]), 'the first API step is the sign-in');
  assert.deepEqual(Object.values(at), Object.values(at).toSorted((a, b) => a - b));
  assert.equal(new Set([assetId, roomId, inviteId]).size, 3);
  assert.deepEqual(JSON.parse(steps[at.addAsset].body), { assetId });
  assert.equal(pathOf(steps[at.createInvite]), `/api/rooms/${roomId}/invites`);
  assert.equal(JSON.parse(steps[at.createInvite].responseBody).data.roomId, roomId);
  for (const index of [at.readInvite, at.revokeInvite]) {
    assert.equal(pathOf(steps[index]), `/api/rooms/${roomId}/invites/${inviteId}`);
    assert.equal(steps[index].status, 200);
  }
});

test('correlation on the share recording links every id to the call that made it, the invite id included', () => {
  const { links, unlinked } = correlate(steps);
  const idLinks = links.filter(({ where }) => where !== 'header');
  const sources = { [assetId]: at.createAsset, [roomId]: at.createRoom, [inviteId]: at.createInvite };

  assert.deepEqual(unlinked, []);
  assert.deepEqual([...new Set(idLinks.map(({ value }) => value))].toSorted(), [assetId, roomId, inviteId].toSorted());
  for (const link of idLinks) {
    assert.deepEqual([link.fromStep, link.fromPath], [sources[link.value], ['data', 'id']], `${link.value} in step ${link.toStep}`);
  }
  // The fourth hop: the invite id, itself made by a call that needed the room id, goes into two later paths.
  const inviteLinks = idLinks.filter(({ value }) => value === inviteId);
  assert.deepEqual(inviteLinks.map(({ toStep, where }) => [toStep, where]), [[at.readInvite, 'path'], [at.revokeInvite, 'path']]);
  for (const index of [at.createInvite, at.readInvite, at.revokeInvite]) {
    assert.ok(idLinks.some(({ toStep, value, where }) => toStep === index && value === roomId && where === 'path'), `step ${index} takes the room id`);
  }
});

test('scripts from the share recording hold none of the three recorded ids and ask only for PASSWORD', () => {
  const { links } = correlate(steps);
  const [bash, ts] = [generateBash(steps, links), generateTypeScript(steps, links)];

  for (const script of [bash, ts]) {
    for (const id of [assetId, roomId, inviteId]) assert.ok(!script.includes(id), `${id} is not in the script`);
    assert.doesNotMatch(script, /X_CSRF_TOKEN|\bCOOKIE\b|demo-password|session_token/);
  }
  assert.deepEqual(bash.match(/^[A-Z_0-9]+(?==\$\{[A-Z_0-9]+:\?)/gm), ['PASSWORD']);
  assert.deepEqual(ts.match(/missing\("[^"]+"\)/g), ['missing("PASSWORD")']);
});

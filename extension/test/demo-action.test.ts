// The fixture recorded on demo/ after a room could be renamed with a Server Action. Pure: no server needed.
// The end-to-end replay of this fixture is demo/tests/replay.spec.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { correlate } from '../lib/correlate.ts';
import { blockers, generateBash, generateTypeScript } from '../lib/codegen.ts';
import type { Step } from '../lib/types.ts';
import { isDemoWrite, isSignIn, itemAt, loadActionEntries, loadActionSteps, responseId, text, there } from './helpers.ts';

const steps = loadActionSteps();
const header = (step: Step, wanted: string): string | undefined => step.headers.find(({ name }) => name.toLowerCase() === wanted)?.value;
const pathOf = (step: Step): string => new URL(step.url).pathname;
const actionAt = steps.findIndex((step) => header(step, 'next-action') !== undefined);
const action = itemAt(steps, actionAt);
const writes = steps.filter((step) => isDemoWrite(step) && !step.leftOut);
const [createAsset, createRoom, addAsset] = [itemAt(writes, 0), itemAt(writes, 1), itemAt(writes, 2)];
const [assetId, roomId] = [responseId(createAsset), responseId(createRoom)];

test('the recording holds one Server Action: a POST to the page with a Next-Action header and a text/x-component answer', () => {
  const entry = there(loadActionEntries().find(({ request }) => there(request.headers, 'its headers').some(({ name }) => name.toLowerCase() === 'next-action')), 'the entry of the action');

  assert.equal(steps.filter((step) => header(step, 'next-action') !== undefined).length, 1);
  assert.equal(entry._resourceType, 'fetch', 'Chrome reports it as a fetch, like a JSON call');
  assert.deepEqual([action.method, pathOf(action), action.status], ['POST', '/', 200]);
  assert.match(text(header(action, 'next-action'), 'the action id'), /^[0-9a-f]{42}$/);
  assert.match(text(header(action, 'content-type'), 'its content type'), /^multipart\/form-data; boundary=/);
  assert.equal(there(there(entry.response, 'its response').content, 'its content').mimeType, 'text/x-component');
  // The body is React's encoding of renameRoom(roomId, formData), and the answer is React's stream of rows.
  assert.ok(text(action.body, 'its body').includes(`["${roomId}","$K1"]`) && text(action.body, 'its body').includes('name="_1_name"'));
  assert.match(text(action.responseBody, 'its answer'), /^0:\{.*\}\n1:\{"name":"Main boardroom"\}\n$/);
});

test('the Server Action and the two ?_rsc= page fetches are steps marked as left out, each with its reason', () => {
  const leftOut = steps.flatMap((step, index) => (step.leftOut ? [[index, step.leftOut]] : []));
  const pageFetches = steps.filter((step) => new URL(step.url).searchParams.has('_rsc'));

  assert.ok(isSignIn(itemAt(steps, 0)), 'the first step is the sign-in');
  assert.equal(pageFetches.length, 2);
  assert.equal(leftOut.length, 3);
  assert.match(text(action.leftOut, 'its reason'), /^Next\.js Server Action: /);
  for (const step of pageFetches) assert.match(text(step.leftOut, 'its reason'), /^Next\.js page fetch \(\?_rsc=\): /);
  // The action sits between the JSON calls: the room is created before it and the clock is added after it.
  assert.ok(steps.indexOf(createRoom) < actionAt && actionAt < steps.indexOf(addAsset));
});

test('correlation on the action recording links the two ids of the JSON calls and takes nothing from or to a left-out step', () => {
  const { links, unlinked, blocked } = correlate(steps);
  const idLinks = links.filter(({ where }) => where !== 'header');

  assert.deepEqual(idLinks.map(({ where, value, toStep }) => ({ where, value, toStep })), [
    { where: 'path', value: roomId, toStep: steps.indexOf(addAsset) },
    { where: 'body', value: assetId, toStep: steps.indexOf(addAsset) },
  ]);
  for (const { toStep, fromStep } of links) assert.ok(!itemAt(steps, toStep).leftOut && !itemAt(steps, fromStep).leftOut);
  assert.deepEqual(unlinked, [], 'the action id and the room id in the action are not reported: they are not sent');
  assert.deepEqual(blocked, []);
  assert.deepEqual(blockers(steps, links), []);
});

test('scripts from the action recording leave the three steps out with a comment naming each, and keep the numbers of the others', () => {
  const { links } = correlate(steps);
  const sent = steps.length - 3;

  for (const [script, comment] of [[generateBash(steps, links), '#'], [generateTypeScript(steps, links), '//']] satisfies [string, string][]) {
    assert.ok(script.includes(`${comment} ${actionAt + 1}. Left out: POST / (${action.leftOut})`), script);
    assert.equal(script.split('Left out: GET /?_rsc=').length - 1 >= 2, true, 'both page fetches are named');
    assert.ok(script.includes(`replays ${sent} recorded requests`));
    assert.ok(script.includes('3 more were left out'));
    // Nothing of the action is sent or kept: not its id, its body or its answer.
    assert.doesNotMatch(script, /next-action|WebKitFormBoundary|\$K1|Main boardroom|multipart/i);
    assert.ok(!script.includes(text(header(action, 'next-action'), 'the action id')));
    for (const id of [assetId, roomId]) assert.ok(!script.includes(id), `${id} is not in the script`);
    // The JSON call after the action keeps its recorded number.
    assert.ok(script.includes(`${steps.indexOf(addAsset) + 1}. POST /api/rooms/`));
    assert.doesNotMatch(script, /X_CSRF_TOKEN|\bCOOKIE\b|demo-password|session_token/);
  }
  assert.deepEqual(generateBash(steps, links).match(/^[A-Z_0-9]+(?==\$\{[A-Z_0-9]+:\?)/gm), ['PASSWORD']);
  assert.deepEqual(generateTypeScript(steps, links).match(/missing\("[^"]+"\)/g), ['missing("PASSWORD")']);
});

test('both scripts say at run time which steps they leave out', () => {
  const { links } = correlate(steps);
  const line = `${actionAt + 1}. Left out: POST / (${action.leftOut})`;

  assert.ok(generateBash(steps, links).includes(`echo '${line}' >&2`));
  assert.ok(generateTypeScript(steps, links).includes(`console.error(${JSON.stringify(line)});`));
});

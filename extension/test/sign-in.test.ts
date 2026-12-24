// Which step signs in, by the three rules of extension/lib/sign-in.ts in their order, and the line that the panel and the command show
// for it: a step that sends a password, else one that sets the cookie that later steps send, else one whose answer gives the token of
// a later Authorization header. The refusal test names the same step. All values here are made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import { generateTypeScript } from "../lib/codegen.ts";
import { correlate } from "../lib/correlate.ts";
import { buildPlan, cookieNote, signInNote } from "../lib/plan.ts";
import { readSteps } from "../lib/refusal-steps.ts";
import { findSignIn, refusedAdvice } from "../lib/sign-in.ts";
import type { Step } from "../lib/types.ts";
import { isSignIn, loadDemoSteps, makeStep } from "./helpers.ts";

const API = "https://api.test";
const SESSION = "sid=made-up-session-1";
const TOKEN = "made-up-token-4f2a9c";

const linksOf = (steps: Step[]) => correlate(steps).links;
const found = (steps: Step[]) => findSignIn(steps, linksOf(steps));
const lineOf = (steps: Step[], redact = false): string =>
  signInNote(steps, linksOf(steps), redact);

const rooms = (headers: Step["headers"] = []): Step =>
  makeStep({ url: `${API}/api/rooms`, headers, response: { rooms: [] } });
const withCookie = rooms([{ name: "Cookie", value: SESSION }]);
const passwordStep = (path: string, body: unknown, status = 200): Step => ({
  ...makeStep({ method: "POST", url: `${API}${path}`, body }),
  status,
});
const cookieSetter = (path: string): Step => ({
  ...makeStep({ method: "POST", url: `${API}${path}`, body: { remember: 1 } }),
  setCookies: ["sid"],
});
const tokenStep = makeStep({
  method: "POST",
  url: `${API}/api/token`,
  body: { client: "web" },
  response: { access_token: TOKEN },
});
const withToken = rooms([{ name: "Authorization", value: `Bearer ${TOKEN}` }]);

test("rule 1: the first step that sends a password and got an answer below 400 signs in, and the line names it with the recorded password", () => {
  const steps = loadDemoSteps();
  const index = steps.findIndex(isSignIn);

  assert.deepEqual(found(steps), { index, rule: "password" });
  assert.equal(
    lineOf(steps),
    `Step ${index + 1} signs in: POST /api/auth/sign-in/email. Each run signs in again with the recorded user name and password.`
  );
});

test("rule 1 needs no user name field, and passes over a refused, an unanswered and a left-out step that sent a password", () => {
  const steps = [
    passwordStep("/api/login", { email: "a@b.test", password: "wrong" }, 401),
    passwordStep("/api/login", { email: "a@b.test", password: "lost" }, 0),
    {
      ...passwordStep("/api/login", { password: "left" }),
      leftOut: "Removed in the panel",
    },
    passwordStep("/api/unlock", { pin: "1", passcode: "made-up-code" }),
    withCookie,
  ];

  assert.deepEqual(found(steps), { index: 3, rule: "password" });
  assert.match(lineOf(steps), /^Step 4 signs in: POST \/api\/unlock\. /u);
});

test("rule 1 comes before rule 2: a step that set the session cookie earlier is not the sign-in when a later one sends a password", () => {
  const steps = [
    cookieSetter("/api/csrf"),
    passwordStep("/api/login", { email: "a@b.test", password: "made-up" }),
    withCookie,
  ];

  assert.deepEqual(found(steps), { index: 1, rule: "password" });
});

test("rule 2: without a password, the step that set the cookie that later steps send signs in, and the line says it is sent again", () => {
  const steps = [rooms(), cookieSetter("/api/session"), withCookie];

  assert.deepEqual(found(steps), { index: 1, rule: "cookie" });
  assert.equal(
    lineOf(steps),
    "Step 2 signs in: POST /api/session. Each run sends it again and uses the cookie it answers."
  );
});

test("rule 2 does not name a step that set a cookie which was already sent before it, nor one whose cookie no later step sends", () => {
  assert.equal(
    found([withCookie, cookieSetter("/api/refresh"), withCookie]),
    null
  );
  assert.equal(found([cookieSetter("/api/session"), rooms()]), null);
  assert.equal(
    found([
      cookieSetter("/api/session"),
      { ...withCookie, url: "https://other.test/api/rooms" },
    ]),
    null,
    "a cookie goes only to its own address"
  );
});

test("rule 3: without a password or a cookie, the step whose answer gives the token of a later Authorization header signs in", () => {
  const steps = [rooms(), tokenStep, withToken];

  assert.deepEqual(found(steps), { index: 1, rule: "token" });
  assert.equal(
    lineOf(steps),
    "Step 2 signs in: POST /api/token. Each run sends it again and uses the token it answers."
  );
});

test("rule 3 follows the links that are ticked: an unticked link names no sign-in", () => {
  assert.equal(findSignIn([tokenStep, withToken], []), null);
});

test("a recording with no password, no cookie that a step set and no linked token has no sign-in and no line", () => {
  const steps = [rooms(), withCookie, withToken];

  assert.equal(found(steps), null);
  assert.equal(lineOf(steps), "");
  assert.equal(found([]), null);
  assert.equal(buildPlan(steps, linksOf(steps), false).signIn, null);
});

test("a site with no sign-in, whose page load set the session cookie, has no sign-in line, and its cookie note stays", () => {
  const form = {
    name: "Content-Type",
    value: "application/x-www-form-urlencoded",
  };
  const session = { name: "Cookie", value: "PHPSESSID=fake-session-2" };
  const steps = [
    {
      ...makeStep({
        method: "POST",
        url: "https://jobs.test/aJaxsavedsearch.php",
        headers: [session, form],
      }),
      body: "action=get",
    },
    makeStep({
      url: "https://jobs.test/aJaxupdate_objectcounts.php",
      headers: [session],
    }),
    {
      ...makeStep({
        method: "POST",
        url: "https://jobs.test/aJaxsearchflashjob.php",
        headers: [session, form],
      }),
      body: "searchTerm=nurse&loc=Austin",
    },
  ];

  assert.equal(found(steps), null);
  assert.equal(lineOf(steps), "");
  assert.match(cookieNote(steps), /^No sign-in call was recorded/u);
});

test("the plan names the sign-in step and the variable of its password; a cleaned file's line says where the password comes from", () => {
  const steps = loadDemoSteps();
  const index = steps.findIndex(isSignIn);
  const plan = buildPlan(steps, linksOf(steps), true);

  assert.deepEqual(plan.signIn, {
    name: plan.steps[index]?.name,
    number: index + 1,
    rule: "password",
    passwords: ["QADADDY_PASSWORD"],
  });
  assert.equal(
    lineOf(steps, true),
    `Step ${index + 1} signs in: POST /api/auth/sign-in/email. Each run signs in again with the password from QADADDY_PASSWORD.`
  );
  const token = [tokenStep, withToken];
  assert.deepEqual(buildPlan(token, linksOf(token), false).signIn, {
    name: "token1",
    number: 1,
    rule: "token",
    passwords: [],
  });
});

test("after a refused try with another password, the sign-in names the variable that its own password got, in the line and in the script", () => {
  const steps = [
    passwordStep(
      "/api/login",
      { email: "a@b.test", password: "made-up-old" },
      401
    ),
    passwordStep("/api/login", { email: "a@b.test", password: "made-up-new" }),
    withCookie,
  ];
  const links = linksOf(steps);

  assert.deepEqual(buildPlan(steps, links, true).signIn?.passwords, [
    "QADADDY_PASSWORD_2",
  ]);
  assert.equal(
    lineOf(steps, true),
    "Step 2 signs in: POST /api/login. Each run signs in again with the password from QADADDY_PASSWORD_2."
  );
  assert.ok(
    generateTypeScript(steps, links).includes(
      '"The recorded password may have changed: set QADADDY_PASSWORD_2, or record again."'
    )
  );
});

test("a secret that QADaddy found is not in the line, also when the address of the sign-in repeats it", () => {
  const password = "made-up-pass-9z";
  const token = "made-up-token-in-path-7q";
  const byPassword = [
    passwordStep(`/api/login/${password}`, { password }),
    withCookie,
  ];
  const byToken = [
    passwordStep(`/api/login/${token}/start`, { password }),
    rooms([{ name: "Authorization", value: `Bearer ${token}` }]),
  ];

  assert.equal(
    lineOf(byPassword),
    "Step 1 signs in: POST /api/login/{recorded value}. Each run signs in again with the recorded user name and password."
  );
  assert.equal(
    lineOf(byToken),
    "Step 1 signs in: POST /api/login/{recorded value}/start. Each run signs in again with the recorded user name and password."
  );
});

test("what a refused sign-in advises names the variable of the password, never a value, and says to record again without one", () => {
  assert.equal(
    refusedAdvice(["QADADDY_PASSWORD"]),
    "The recorded password may have changed: set QADADDY_PASSWORD, or record again."
  );
  assert.equal(
    refusedAdvice(["QADADDY_PASSWORD", "QADADDY_PASSWORD_2"]),
    "The recorded password may have changed: set QADADDY_PASSWORD and QADADDY_PASSWORD_2, or record again."
  );
  assert.equal(refusedAdvice([]), "Record again from the sign-in page.");
});

test("the refusal test signs in with the step that the panel names, and with none when that step has no user name field", () => {
  const demo = loadDemoSteps();
  const facts = readSteps(
    demo,
    linksOf(demo),
    buildPlan(demo, linksOf(demo), true)
  );
  assert.equal(facts.signIn?.index, found(demo)?.index);

  const steps = [
    passwordStep("/api/unlock", { passcode: "made-up-code" }),
    passwordStep("/api/login", { email: "a@b.test", password: "made-up" }),
    withCookie,
  ];
  const plan = buildPlan(steps, linksOf(steps), true);

  assert.equal(found(steps)?.index, 0);
  assert.equal(readSteps(steps, linksOf(steps), plan).signIn, null);
});

test("the cookie note says that the cookie runs out and how to get a new one, in both of its forms", () => {
  const note = cookieNote(loadDemoSteps().filter((step) => !isSignIn(step)));

  assert.match(note, /^No sign-in call was recorded/u);
  assert.match(
    note,
    / as QADADDY_COOKIE\. That cookie runs out: record again from the sign-in page\.$/u
  );
  const lost = cookieNote([
    { ...cookieSetter("/api/action"), leftOut: "A Server Action" },
    withCookie,
  ]);
  assert.match(
    lost,
    /^Step 1, which set a cookie, is left out .* That cookie runs out: record again from the sign-in page\.$/u
  );
});

// End-to-end: a sign-in form that the browser sends with a full page load is replayed by each runnable output as it was recorded. The form
// goes form-encoded with a token read from the page load before it, the 303 is the answer and is not followed, and its session cookie goes
// on to the next calls. A wrong password gives the message of a refused sign-in. The TypeScript, bash and the load test run against a site
// on this computer, the Playwright test, the refusal test and the collection in their stand-ins. All values are made up.

import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { promisify } from "node:util";

import { generateBash, generateTypeScript } from "../lib/codegen.ts";
import { generateK6 } from "../lib/k6.ts";
import { pageInputs } from "../lib/page-inputs.ts";
import { generatePlaywright } from "../lib/playwright.ts";
import { chainOf, postmanOf, refusalTest } from "../lib/recording.ts";
import {
  PASSWORD,
  SECOND,
  TOKEN,
  formRecording,
  formSite,
  formsSent,
} from "./form-sign-in-shared.ts";
import type { Extra, FormAnswer, FormRequest } from "./form-sign-in-shared.ts";
import {
  endOf,
  get,
  listening,
  messageOf,
  portOf,
  stringOf,
} from "./helpers.ts";
import { play as playLoad } from "./k6-stand-in.ts";
import type { SiteAnswer, SiteCall } from "./mini-site.ts";
import { runRefusals } from "./mini-site.ts";
import { TOOLS, playCollection } from "./postman-stand-in.ts";
import type { PostmanCall, PostmanReply } from "./postman-stand-in.ts";
import { recordingOf } from "./redact-shared.ts";
import { answer, play } from "./stand-in.ts";
import type { CallOptions, SentCall } from "./stand-in.ts";

const run = promisify(execFile);
const WRONG = "wrong-made-up-value";
const MESSAGE = (step: number): string =>
  `The sign-in (step ${step}) was refused with 401. The recorded password may have changed: set QADADDY_PASSWORD, or record again.`;
const SID = /\bsid=(?<sid>[^;]+)/u;
const TOKENS = [true, false];
const signInStep = (token: boolean): number => (token ? 2 : 1);
/** The routes a replay asks for: the page load only when the form sends its token, and never the page the redirect leads to. */
const routesFor = (token: boolean): string[] => [
  ...(token ? ["GET /login"] : []),
  "POST /login",
  "GET /api/rooms",
];
const withToken = (token: boolean): string =>
  token ? "with a token from the page" : "without a token";

const missingTools = ["bash", "curl", "jq"].filter((tool) => {
  try {
    execFileSync(tool, ["--version"], { stdio: "ignore" });
    return false;
  } catch {
    return true;
  }
});
const noTools =
  missingTools.length > 0 ? `needs ${missingTools.join(", ")}` : false;

const chainFor = (token: boolean, rooms = false) => {
  const { steps, activeLinks } = chainOf(
    recordingOf(formRecording({ token, rooms }))
  );
  return { steps, links: activeLinks };
};

const sidOf = (cookie: string | undefined): string | undefined =>
  SID.exec(cookie ?? "")?.groups?.sid;
const isJson = ({ body }: FormAnswer): boolean => body.startsWith("{");

// ---------- the site on this computer ----------

let site = formSite();
let server: Server;
let base: string;
let dir: string;

const textOf = async (request: IncomingMessage): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf-8");
};

before(async () => {
  server = createServer(async (request, response) => {
    const body = await textOf(request);
    const given = site.answer({
      method: request.method ?? "",
      path: new URL(request.url ?? "", "http://site").pathname,
      sid: sidOf(request.headers.cookie),
      type: request.headers["content-type"] ?? "",
      body,
    });
    response
      .writeHead(given.status, {
        "Content-Type": isJson(given)
          ? "application/json"
          : "text/html; charset=utf-8",
        ...(given.sid === undefined
          ? {}
          : { "Set-Cookie": `sid=${given.sid}; Path=/; HttpOnly` }),
        ...(given.location === undefined ? {} : { Location: given.location }),
      })
      .end(given.body);
  });
  await listening(server);
  base = `http://127.0.0.1:${portOf(server)}`;
  dir = mkdtempSync(path.join(tmpdir(), "qadaddy-form-e2e-"));
});

after(() => {
  rmSync(dir, { recursive: true, force: true });
  server.close();
  server.closeAllConnections();
});

/** What a run of a script did at the site: the routes it asked for, and whether each API call came with a session. */
const routesOf = (seen: FormRequest[]): string[] =>
  seen.map(({ method, path: where }) => `${method} ${where}`);

const ranScript = async (
  file: string,
  text: string,
  command: string[],
  env: Record<string, string> = {}
): Promise<{ code: number; stdout: string; stderr: string }> => {
  writeFileSync(path.join(dir, file), text);
  const ended = await endOf(
    run(command[0] ?? "", command.slice(1), {
      cwd: dir,
      env: { PATH: process.env.PATH, BASE_URL: base, ...env },
    })
  );
  return {
    code: Number(get(ended, "code") ?? 0),
    stdout: String(get(ended, "stdout") ?? ""),
    stderr: stringOf(get(ended, "stderr"), "what the script printed"),
  };
};

const SCRIPTS = [
  {
    name: "TypeScript",
    skip: false,
    start: (token: boolean, env?: Record<string, string>) => {
      const { steps, links } = chainFor(token);
      return ranScript(
        "chain.mts",
        generateTypeScript(steps, links, { redact: false }),
        [process.execPath, "chain.mts"],
        env
      );
    },
  },
  {
    name: "bash",
    skip: noTools,
    start: (token: boolean, env?: Record<string, string>) => {
      const { steps, links } = chainFor(token);
      return ranScript(
        "chain.sh",
        generateBash(steps, links, { redact: false }),
        ["bash", "chain.sh"],
        env
      );
    },
  },
];

for (const { name, skip, start } of SCRIPTS) {
  for (const token of TOKENS) {
    test(
      `${name}: a form sign-in ${withToken(token)} is sent form-encoded, its redirect is not followed, and its cookie signs in the next call`,
      { skip },
      async () => {
        site = formSite({ token });

        const { code, stderr } = await start(token);

        assert.equal(code, 0, stderr);
        assert.deepEqual(routesOf(site.seen), routesFor(token));
        const [form] = formsSent(site.seen);
        assert.equal(form?.get("password"), PASSWORD);
        if (token) {
          assert.notEqual(form?.get("form_token"), TOKEN);
        }
        assert.ok(site.seen.at(-1)?.sid !== undefined);
      }
    );

    test(
      `${name}: a refused form sign-in ${withToken(token)} stops the script and says why, with no value`,
      { skip },
      async () => {
        site = formSite({ token });

        const { code, stderr } = await start(token, {
          QADADDY_PASSWORD: WRONG,
        });

        assert.equal(code, 1);
        assert.ok(stderr.includes(MESSAGE(signInStep(token))), stderr);
        assert.ok(!stderr.includes(WRONG), stderr);
        assert.ok(!routesOf(site.seen).includes("GET /api/rooms"));
      }
    );
  }
}

test("TypeScript: a form whose answer sets no cookie is sent the same way, by a script without a cookie jar", async () => {
  site = formSite();
  const [page, post] = formRecording();
  const cookieless = post && {
    ...post,
    response: {
      ...post.response,
      headers: (post.response?.headers ?? []).filter(
        ({ name }) => name !== "Set-Cookie"
      ),
    },
  };
  const { steps, activeLinks } = chainOf(
    recordingOf([page, cookieless].flatMap((one) => one ?? []))
  );
  const script = generateTypeScript(steps, activeLinks, { redact: false });
  assert.ok(!script.includes("cookiesFor("), script);

  const { code, stderr } = await ranScript("cookieless.mts", script, [
    process.execPath,
    "cookieless.mts",
  ]);

  assert.equal(code, 0, stderr);
  assert.deepEqual(routesOf(site.seen), ["GET /login", "POST /login"]);
});

// ---------- Playwright, in its stand-in ----------

/** Answers as Playwright's request context would, with one cookie jar: a redirect is followed unless maxRedirects is 0. */
const playwrightSite = (token: boolean, extra: Extra = "none") => {
  const formsite = formSite({ token, extra });
  const options: (CallOptions | undefined)[] = [];
  let sid: string | undefined;
  const ask = (request: Omit<FormRequest, "sid">): FormAnswer => {
    const given = formsite.answer({ ...request, sid });
    sid = given.sid ?? sid;
    return given;
  };
  const reply = (call: SentCall, _index: number, given?: CallOptions) => {
    options.push(given);
    const contentType = call.headers["Content-Type"];
    let got = ask({
      method: call.method,
      path: new URL(call.url).pathname,
      type: typeof contentType === "string" ? contentType : "",
      body:
        typeof call.data === "string" ? call.data : JSON.stringify(call.data),
    });
    if (got.location !== undefined && given?.maxRedirects !== 0) {
      got = ask({ method: "GET", path: got.location, type: "", body: "" });
    }
    return answer(got.status, isJson(got) ? JSON.parse(got.body) : got.body);
  };
  return { site: formsite, options, reply };
};

for (const token of TOKENS) {
  test(`Playwright: a form sign-in ${withToken(token)} is sent as recorded, and no page load follows a redirect`, async () => {
    const { steps, links } = chainFor(token);
    const replay = playwrightSite(token);

    const { error, sent } = await play(
      generatePlaywright(steps, links, { redact: false }),
      { reply: replay.reply }
    );

    assert.equal(error, null, error === null ? "" : messageOf(error));
    assert.deepEqual(routesOf(replay.site.seen), routesFor(token));
    const pages = sent.flatMap((call, at) =>
      call.url.endsWith("/login") ? [replay.options[at]?.maxRedirects] : []
    );
    assert.deepEqual(pages, token ? [0, 0] : [0]);
    assert.notEqual(formsSent(replay.site.seen)[0]?.get("form_token"), TOKEN);
  });

  test(`Playwright: a refused form sign-in ${withToken(token)} fails its step with the reason`, async () => {
    const { steps, links } = chainFor(token);
    const replay = playwrightSite(token);

    const { error } = await play(
      generatePlaywright(steps, links, { redact: false }),
      { env: { QADADDY_PASSWORD: WRONG }, reply: replay.reply }
    );

    assert.ok(messageOf(error).startsWith(MESSAGE(signInStep(token))));
    assert.ok(!messageOf(error).includes(WRONG));
  });
}

// ---------- the refusal test, in its stand-in ----------

const refusalSite = (token: boolean, extra: Extra = "none") => {
  const formsite = formSite({ token, extra });
  return {
    seen: formsite.seen,
    answerTo: (call: SiteCall): SiteAnswer => {
      const contentType = call.headers["Content-Type"];
      const given = formsite.answer({
        method: call.method,
        path: new URL(call.url).pathname,
        sid: call.cookies.sid,
        type: contentType ?? "",
        body:
          typeof call.data === "string" ? call.data : JSON.stringify(call.data),
      });
      return {
        status: given.status,
        body: given.body,
        ...(given.sid === undefined ? {} : { cookies: { sid: given.sid } }),
        location: given.location,
      };
    },
  };
};
const BOTH = {
  QADADDY_EMAIL_2: SECOND.email,
  QADADDY_PASSWORD_2: SECOND.password,
};

for (const token of TOKENS) {
  test(`refusal test: both users sign in with a form ${withToken(token)}, and the calls after it are refused to nobody and to the other user`, async () => {
    const recording = recordingOf(formRecording({ token, rooms: true }));
    const refusalsite = refusalSite(token);

    const { problems, sent } = await runRefusals(
      refusalTest(recording, { redact: false }).text,
      refusalsite,
      { env: BOTH }
    );

    assert.deepEqual(problems, []);
    const forms = formsSent(refusalsite.seen);
    assert.deepEqual(
      forms.map((form) => form.get("email")),
      ["sam@example.com", SECOND.email]
    );
    assert.ok(forms.every((form) => form.get("form_token") !== TOKEN));
    assert.ok(
      sent
        .filter(({ url }) => url.endsWith("/login"))
        .every(({ options }) => options.maxRedirects === 0)
    );
    assert.ok(!routesOf(refusalsite.seen).includes("GET /"));
  });

  test(`refusal test: a refused form sign-in ${withToken(token)} of the first user says why`, async () => {
    const recording = recordingOf(formRecording({ token, rooms: true }));

    const { problems } = await runRefusals(
      refusalTest(recording, { redact: false }).text,
      refusalSite(token),
      { env: { ...BOTH, QADADDY_PASSWORD: WRONG } }
    );

    assert.ok(problems[0]?.startsWith(MESSAGE(signInStep(token))), problems[0]);
    assert.ok(!problems.join("\n").includes(WRONG));
  });
}

// ---------- the load test, in its stand-in, against the site ----------

for (const token of TOKENS) {
  test(`load test: a round signs in with a form ${withToken(token)} and passes`, async () => {
    site = formSite({ token });
    const { steps, links } = chainFor(token);

    const { checks, rates, said } = await playLoad(
      generateK6(steps, links, { redact: false }),
      { env: { BASE_URL: base } }
    );

    assert.equal(said, "");
    assert.ok(
      checks.every(({ passed }) => passed),
      JSON.stringify(checks)
    );
    assert.deepEqual(rates, { rounds_passed: [true] });
    assert.deepEqual(routesOf(site.seen), routesFor(token));
    assert.notEqual(formsSent(site.seen)[0]?.get("form_token"), TOKEN);
  });

  test(`load test: a refused form sign-in ${withToken(token)} ends the round and says why`, async () => {
    site = formSite({ token });
    const { steps, links } = chainFor(token);

    const { rates, said } = await playLoad(
      generateK6(steps, links, { redact: false }),
      { env: { BASE_URL: base, QADADDY_PASSWORD: WRONG } }
    );

    assert.deepEqual(rates, { rounds_passed: [false] });
    assert.equal(said, MESSAGE(signInStep(token)));
  });
}

// ---------- the collection, in Postman's and Bruno's stand-in ----------

const collectionSite = (token: boolean, extra: Extra = "none") => {
  const formsite = formSite({ token, extra });
  const reply = ({ method, url, headers, body }: PostmanCall): PostmanReply => {
    const given = formsite.answer({
      method,
      path: new URL(url).pathname,
      sid: sidOf(headers.Cookie),
      type: headers["Content-Type"] ?? "",
      body: body ?? "",
    });
    return {
      status: given.status,
      body: isJson(given) ? JSON.parse(given.body) : given.body,
      cookie: given.sid === undefined ? undefined : `sid=${given.sid}; Path=/`,
    };
  };
  return { site: formsite, reply };
};

for (const tool of TOOLS) {
  for (const token of TOKENS) {
    test(`collection in ${tool}: a form sign-in ${withToken(token)} signs in the next request`, async () => {
      const { site: formsite, reply } = collectionSite(token);
      const { text } = postmanOf(recordingOf(formRecording({ token })));

      const played = await playCollection(text, {
        tool,
        reply,
        set: { BASE_URL: "https://forms.test" },
      });

      assert.deepEqual(played.failures, []);
      assert.deepEqual(routesOf(formsite.seen), routesFor(token));
      assert.notEqual(formsSent(formsite.seen)[0]?.get("form_token"), TOKEN);
    });

    test(`collection in ${tool}: a refused form sign-in ${withToken(token)} says why`, async () => {
      const { reply } = collectionSite(token);
      const { text } = postmanOf(recordingOf(formRecording({ token })));

      const played = await playCollection(text, {
        tool,
        reply,
        set: { BASE_URL: "https://forms.test", QADADDY_PASSWORD: WRONG },
      });

      assert.ok(
        played.failures.some((one) => one.includes(MESSAGE(signInStep(token)))),
        played.failures.join("\n")
      );
      assert.ok(!played.failures.join("\n").includes(WRONG));
    });
  }
}

// ---------- a form that the site adds before the sign-in form ----------
// The recording has the sign-in form as the second form of its page. The site now has another form first, with a token of the same name
// that the sign-in refuses: each output reads the sign-in form all the same, by its address, or by its field names when that changed.

const EXTRAS: Exclude<Extra, "none">[] = ["address", "names"];
const foundBy = (extra: Extra): string =>
  extra === "address" ? "by its address" : "by the names of its fields";

for (const extra of EXTRAS) {
  for (const { name, skip, start } of SCRIPTS) {
    test(
      `${name}: with a form added before the sign-in form, the sign-in form is found ${foundBy(extra)} and its token signs in`,
      { skip },
      async () => {
        site = formSite({ extra });

        const { code, stderr } = await start(true);

        assert.equal(code, 0, stderr);
        assert.deepEqual(routesOf(site.seen), routesFor(true));
      }
    );
  }

  test(`Playwright: with a form added before the sign-in form, the sign-in form is found ${foundBy(extra)}`, async () => {
    const { steps, links } = chainFor(true);
    const replay = playwrightSite(true, extra);

    const { error } = await play(
      generatePlaywright(steps, links, { redact: false }),
      { reply: replay.reply }
    );

    assert.equal(error, null, error === null ? "" : messageOf(error));
    assert.deepEqual(routesOf(replay.site.seen), routesFor(true));
  });

  test(`refusal test: with a form added before the sign-in form, both users find the sign-in form ${foundBy(extra)}`, async () => {
    const recording = recordingOf(formRecording({ token: true, rooms: true }));

    const { problems } = await runRefusals(
      refusalTest(recording, { redact: false }).text,
      refusalSite(true, extra),
      { env: BOTH }
    );

    assert.deepEqual(problems, []);
  });

  test(`load test: with a form added before the sign-in form, a round finds the sign-in form ${foundBy(extra)} and passes`, async () => {
    site = formSite({ extra });
    const { steps, links } = chainFor(true);

    const { rates, said } = await playLoad(
      generateK6(steps, links, { redact: false }),
      { env: { BASE_URL: base } }
    );

    assert.equal(said, "");
    assert.deepEqual(rates, { rounds_passed: [true] });
  });

  for (const tool of TOOLS) {
    test(`collection in ${tool}: with a form added before the sign-in form, the sign-in form is found ${foundBy(extra)}`, async () => {
      const { site: formsite, reply } = collectionSite(true, extra);
      const { text } = postmanOf(recordingOf(formRecording()));

      const played = await playCollection(text, {
        tool,
        reply,
        set: { BASE_URL: "https://forms.test" },
      });

      assert.deepEqual(played.failures, []);
      assert.deepEqual(routesOf(formsite.seen), routesFor(true));
    });
  }
}

// ---------- the helper each output runs reads a page as the recorder did ----------
// The helper of the collection is the same text without its types; the runs of the collection above read the page with it.

const PAGES = [
  `<form><input type="hidden" name="form_token" value="a&amp;b&#39;c&#x41;"><input name='email' value='x@y.test'><input name=bare value=one></form>`,
  `<INPUT NAME="Up" VALUE="&quot;Q&quot;"><input name="up" value="second"><input name="Up" value="later">`,
  `<input value="no name"><input name="empty"><input name="__proto__" value="p"><input name="far" value="&#1114112;&#x110000;">`,
  "no page at all",
  `<input name="data-name" value="1"><input data-name="2" name="real" value="&lt;&gt;&apos;&AMP;&#X41;">`,
  `<input name="half" value="&#55296;&#xDFFF;"><input\tname="tab"\nvalue="line"><input name="emoji" value="&#128512;\u{1F600}">`,
  `<input name="q" value="outside"><FORM action="/a"><input name="t" value="one"></form><form\naction="/b"><input name="t" value="two"><formation><input name="t" value="three"><form>`,
];

test("TypeScript: the page helper reads each page as the recorder does", async () => {
  const { steps, links } = chainFor(true);
  const script = generateTypeScript(steps, links, { redact: false });
  const start = script.indexOf("function inputsOf(");
  assert.ok(start !== -1, "the script has no inputsOf()");
  const end = script.indexOf("\n}\n", start) + 2;
  const file = path.join(dir, "inputs.mts");
  writeFileSync(
    file,
    `${script.slice(start, end)}\nconsole.log(JSON.stringify(${JSON.stringify(PAGES)}.map(inputsOf)));\n`
  );

  const { stdout } = await run(process.execPath, [file]);

  assert.deepEqual(JSON.parse(stdout), PAGES.map(pageInputs));
});

test(
  "bash: the page helper reads each page as the recorder does",
  { skip: noTools },
  async () => {
    const { steps, links } = chainFor(true);
    const script = generateBash(steps, links, { redact: false });
    const start = script.indexOf("inputs_of() {");
    assert.ok(start !== -1, "the script has no inputs_of");
    const end = script.indexOf("\n}\n", start) + 2;
    const file = path.join(dir, "inputs.sh");
    writeFileSync(
      file,
      `${script.slice(start, end)}\nfor page in "$@"; do inputs_of <<<"$page"; done\n`
    );

    const { stdout } = await run("bash", [file, ...PAGES]);

    assert.deepEqual(
      stdout
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
      PAGES.map(pageInputs)
    );
  }
);

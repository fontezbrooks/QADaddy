// A stand-in for k6, so that a generated load test can run with nothing installed. It does what the real k6 was seen to do: a name with "::"
// is refused, a failed call is thrown or logged with its address, and a call without a jar uses the one that the user has for the whole round.

import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before } from "node:test";
import { pathToFileURL } from "node:url";

import { get, recordOf } from "./helpers.ts";

const K6 = `
export const check = (value, tests) => Object.entries(tests).map(([name, test]) => {
  if (name.includes('::')) throw new Error("group and check names may not contain '::'");
  const passed = Boolean(test(value));
  globalThis.k6Notes.checks.push({ name, passed });
  return passed;
}).every(Boolean);
export const sleep = (seconds) => { globalThis.k6Notes.sleeps.push(seconds); };
`;
const METRICS = `
export class Rate {
  constructor(name) { this.name = name; }
  add(value) { (globalThis.k6Notes.rates[this.name] ??= []).push(value); }
}
`;
const HTTP = `
class CookieJar {
  hosts = new Map();
  cookiesOf(host) { return this.hosts.get(host) ?? this.hosts.set(host, new Map()).get(host); }
  keep(host, line) {
    const [pair, ...attributes] = line.split(';').map((part) => part.trim());
    const [name, ...value] = pair.split('=');
    if (attributes.some((one) => /^max-age=0$/i.test(one))) this.cookiesOf(host).delete(name);
    else this.cookiesOf(host).set(name, value.join('='));
  }
}
const ownJar = new CookieJar();
const asyncRequest = async (method, url, body, params = {}) => {
  const notes = globalThis.k6Notes;
  const { hostname } = new URL(url);
  const jar = params.jar ?? ownJar;
  const name = params.tags?.name ?? url;
  const cookies = [...jar.cookiesOf(hostname)].map((pair) => pair.join('='));
  const { Cookie, ...headers } = params.headers ?? {};
  const cookie = [...(Cookie === undefined ? [] : [Cookie]), ...cookies].join('; ');
  if (body !== null && typeof body !== 'string') throw new TypeError('The stand-in sends text only.');
  try {
    const response = await fetch(url, {
      method,
      headers: cookie === '' ? headers : { ...headers, Cookie: cookie },
      body: body ?? undefined,
      redirect: params.redirects === 0 ? 'manual' : 'follow',
      signal: AbortSignal.timeout(Number.parseFloat(params.timeout ?? '60s') * 1000),
    });
    for (const line of response.headers.getSetCookie()) jar.keep(hostname, line);
    const { status } = response;
    const expected = params.responseCallback ?? [{ min: 200, max: 399 }];
    notes.sent.push({ name, status, isExpected: expected.some((one) => one === status || (status >= one.min && status <= one.max)) });
    return { status, body: await response.text() };
  } catch (error) {
    notes.sent.push({ name, status: 0, isExpected: false });
    const said = \`\${method[0]}\${method.slice(1).toLowerCase()} "\${url}": dial tcp: \${error.cause?.code ?? error.name}\`;
    if (notes.throws) throw new Error(said);
    console.error(\`Request Failed error="\${said}"\`);
    return { status: 0, body: null };
  }
};
export default { CookieJar, asyncRequest, expectedStatuses: (...statuses) => statuses };
`;

/** What the stand-in notes while the users are at work. */
export interface K6Notes {
  checks: { name: string; passed: boolean }[];
  /** The calls with the name under which k6 counts them, and whether k6 counts them as failed. */
  sent: { name: string; status: number; isExpected: boolean }[];
  rates: Record<string, boolean[]>;
  sleeps: number[];
  /** What `options.throw` says. */
  throws: boolean;
}
export interface Played extends K6Notes {
  options: Record<string, unknown>;
  /** All that the script said, as one text. */
  said: string;
}

let dir: string;

before(() => {
  dir = mkdtempSync(path.join(tmpdir(), "qadaddy-k6-"));
  const standIn = path.join(dir, "node_modules/k6");
  mkdirSync(standIn, { recursive: true });
  writeFileSync(
    path.join(standIn, "package.json"),
    '{"type":"module","exports":{".":"./index.js","./http":"./http.js","./metrics":"./metrics.js"}}'
  );
  writeFileSync(path.join(standIn, "index.js"), K6);
  writeFileSync(path.join(standIn, "http.js"), HTTP);
  writeFileSync(path.join(standIn, "metrics.js"), METRICS);
});

after(() => rmSync(dir, { recursive: true, force: true }));

interface Play {
  env?: Record<string, string>;
  users?: number;
  rounds?: number;
  /** Files beside the script, by name, which its open() reads as k6 does: relative to the script, and only while it starts. */
  beside?: Record<string, string>;
}

// k6's open(): a path relative to the script, and an error for a file that is not there.
const opener =
  (folder: string) =>
  (name: string): string =>
    readFileSync(path.join(folder, name), "utf-8");

/** Loads the script once for each user, as k6 does, and lets all users do their rounds at the same time. Without a round it is only loaded. */
export const play = async (
  script: string,
  { env = {}, users = 1, rounds = 1, beside = {} }: Play = {}
): Promise<Played> => {
  const notes: K6Notes = {
    checks: [],
    sent: [],
    rates: {},
    sleeps: [],
    throws: false,
  };
  const said: string[] = [];
  const { error: logError, log } = console;
  const say = (...parts: unknown[]): void => {
    said.push(parts.map(String).join(" "));
  };
  Object.assign(globalThis, { __ENV: env, k6Notes: notes });
  Object.assign(console, { error: say, log: say });
  try {
    const modules: unknown[] = [];
    for (let user = 0; user < users; user += 1) {
      const folder = path.join(dir, randomUUID());
      mkdirSync(folder);
      for (const [name, text] of Object.entries(beside)) {
        writeFileSync(path.join(folder, name), text);
      }
      const file = path.join(folder, "load.mts");
      writeFileSync(file, script);
      Object.assign(globalThis, { open: opener(folder) });
      modules.push(await import(pathToFileURL(file).href));
      Reflect.deleteProperty(globalThis, "open");
    }
    const options = recordOf(get(modules[0], "options"), "the options");
    notes.throws = options.throw === true;
    await Promise.all(
      modules.map(async (module) => {
        const round = get(module, "default");
        if (typeof round !== "function") {
          throw new TypeError("The script has no function for a round.");
        }
        for (let count = 0; count < rounds; count += 1) {
          await round();
        }
      })
    );
    return { ...notes, options, said: said.join("\n") };
  } finally {
    Object.assign(console, { error: logError, log });
    Reflect.deleteProperty(globalThis, "__ENV");
    Reflect.deleteProperty(globalThis, "k6Notes");
  }
};

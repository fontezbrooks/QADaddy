// What the runs of the refusal test share.

import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { inflateRawSync } from "node:zlib";

import { fromHar, toHar } from "../../extension/lib/recording.ts";
import type { Recording } from "../../extension/lib/types.ts";
import { filesUnder } from "./proxy.ts";
import { ranOf } from "./reading.ts";

export const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const CLI = path.join(ROOT, "dist/cli/qadaddy.js");
export const NODE_MODULES = fileURLToPath(
  new URL("../node_modules", import.meta.url)
);
export const FIRST = {
  name: "First",
  email: "first@example.com",
  password: "first-test-password",
};
export const SECOND = {
  name: "Second",
  email: "second@example.com",
  password: "second-test-password",
};
export const ENV = {
  QADADDY_EMAIL: FIRST.email,
  QADADDY_PASSWORD: FIRST.password,
};
export const BOTH = {
  ...ENV,
  QADADDY_EMAIL_2: SECOND.email,
  QADADDY_PASSWORD_2: SECOND.password,
};
// Nothing of the caller's shell may stand in for a value the test should ask for, or change what Playwright prints.
export const {
  QADADDY_COOKIE: ignored1,
  QADADDY_EMAIL: ignored2,
  QADADDY_PASSWORD: ignored3,
  QADADDY_EMAIL_2: ignored4,
  QADADDY_PASSWORD_2: ignored5,
  BASE_URL: ignored6,
  CI: ignored7,
  ...cleanEnv
} = process.env;

export const fixture = (name: string): Recording =>
  fromHar(
    readFileSync(
      new URL(
        `../../extension/test/fixtures/demo-${name}-chain.har.json`,
        import.meta.url
      ),
      "utf-8"
    )
  );
export const save = (recording: Recording): string =>
  toHar(recording, { version: "0.1.0" }).text;

export const exec = promisify(execFile);
/** Runs the tool in `folder`, as a person does. */
export const run = async (
  folder: string,
  names: string[],
  env: NodeJS.ProcessEnv,
  options: string[] = [],
  command = [CLI]
): Promise<{ code: unknown; printed: string }> => {
  const args = [
    ...command,
    "run",
    "--refusals",
    ...names.map((name) => `${name}.har.json`),
    ...(options.length > 0 ? ["--", ...options] : []),
  ];
  const result = await ranOf(
    exec(process.execPath, args, {
      cwd: folder,
      env: { ...cleanEnv, PLAYWRIGHT_HTML_OPEN: "never", ...env },
      maxBuffer: 1e8,
    })
  );
  return { code: result.code, printed: `${result.stdout}${result.stderr}` };
};

/** The texts inside a zip file, as Playwright puts one into its HTML report. */
const unzipped = (zip: Buffer): string[] => {
  const texts: string[] = [];
  for (
    let at = zip.indexOf("PK\u0001\u0002", 0, "latin1");
    at !== -1;
    at = zip.indexOf("PK\u0001\u0002", at + 4, "latin1")
  ) {
    const [method, size, local] = [
      zip.readUInt16LE(at + 10),
      zip.readUInt32LE(at + 20),
      zip.readUInt32LE(at + 42),
    ];
    const start =
      local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = zip.subarray(start, start + size);
    texts.push((method === 0 ? data : inflateRawSync(data)).toString());
  }
  return texts;
};
export const inReport = (html: string): string[] =>
  [
    ...html.matchAll(/data:application\/zip;base64,(?<zip>[A-Za-z0-9+/=]+)/gu),
  ].flatMap(([, data = ""]) => unzipped(Buffer.from(data, "base64")));

/** Everything that a run wrote in `folder`: the tests, the results, and the HTML report, when there is one, with what is packed in it. */
export const writtenIn = (folder: string): string => {
  const files = [".qadaddy", "playwright-report"]
    .filter((name) => existsSync(path.join(folder, name)))
    .flatMap((name) =>
      filesUnder(path.join(folder, name)).map((file) =>
        readFileSync(file, "utf-8")
      )
    );
  return [...files, ...files.flatMap(inReport)].join("\n");
};

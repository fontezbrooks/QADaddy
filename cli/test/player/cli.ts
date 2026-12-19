// The command of the small Playwright: node cli.js test --config <file> [--retries=1] [--repeat-each=2] [--timeout=200]

import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";

import { request, state } from "./index.ts";

const args = process.argv.slice(2);
const optionOf = (name: string, other: number): number =>
  Number(
    args.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1) ??
      other
  );
const configFile = path.resolve(args[args.indexOf("--config") + 1] ?? "");

// As Playwright writes a stack: no frames of its own, and paths in place of addresses.
const errorOf = (error: unknown): { message: string; stack: string } => {
  const { message: text, stack = "" } =
    error instanceof Error ? error : new Error(String(error));
  const frames = stack
    .slice(stack.indexOf(text) + text.length)
    .split("\n")
    .filter((line) => line.includes(".qadaddy"))
    .map((line) => line.replace("async ", "").replace("file://", ""));
  const message = `Error: ${text}`;
  return { message, stack: [message, ...frames].join("\n") };
};

/** What `work` throws, or undefined. */
const errorIn = async (work: Promise<unknown>): Promise<unknown> => {
  try {
    await work;
    return undefined;
  } catch (error) {
    return error;
  }
};

const play = async (
  file: string,
  body: (fixtures: unknown) => Promise<void>,
  retry: number,
  repeatEachIndex: number
): Promise<boolean> => {
  const info = {
    file,
    retry,
    repeatEachIndex,
    status: "passed",
    errors: [{ message: "", stack: "" }].slice(1),
    timeout: optionOf("--timeout", 30_000),
  };
  Object.assign(state, { info, isOver: false });
  const context = request.newContext();
  const note = (error: unknown): void => {
    if (error !== undefined) {
      info.status = info.status === "passed" ? "failed" : info.status;
      info.errors.push(errorOf(error));
    }
  };
  const played = errorIn(body({ request: context }));
  const limit = new AbortController();
  const late = async (): Promise<string> => {
    await wait(info.timeout, undefined, { signal: limit.signal });
    return "late";
  };
  const first = await Promise.race([played, late()]);
  if (first === "late") {
    info.status = "timedOut";
    const message = `\u001B[31mTest timeout of ${info.timeout}ms exceeded.\u001B[39m`;
    info.errors.push({ message, stack: message });
    state.isOver = true;
    context.dispose();
    note(await played);
  } else {
    note(first);
  }
  process.once("unhandledRejection", (error) => error);
  limit.abort();
  for (const hook of state.hooks) {
    note(await errorIn(hook({})));
  }
  console.log(`${info.status} ${path.basename(file)}`);
  for (const { stack } of info.errors) {
    console.log(stack);
  }
  return info.status === "passed";
};

const { default: config }: { default: { testMatch: string[] } } = await import(
  pathToFileURL(configFile).href
);
let failed = 0;
for (const name of config.testMatch) {
  const file = path.join(path.dirname(configFile), name);
  Object.assign(state, { tests: [], hooks: [], info: null });
  await import(pathToFileURL(file).href);
  for (let repeat = 0; repeat < optionOf("--repeat-each", 1); repeat += 1) {
    for (const { body } of state.tests) {
      let isPassed = false;
      for (
        let retry = 0;
        !isPassed && retry <= optionOf("--retries", 0);
        retry += 1
      ) {
        isPassed = await play(file, body, retry, repeat);
      }
      failed += isPassed ? 0 : 1;
    }
  }
}
process.exitCode = failed === 0 ? 0 : 1;

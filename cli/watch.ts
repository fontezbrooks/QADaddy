// Loaded by the config that `qadaddy run` writes, in each process of Playwright. It keeps what the API answers in memory, because the error of a
// test does not hold it: a wrong success comes without its body, and no error names a header. It only listens: the test, its errors and
// its output are the same as without it. Nothing is written for a test that passes.

import { subscribe } from "node:diagnostics_channel";
import { ClientRequest, IncomingMessage } from "node:http";

import { isObject } from "../extension/lib/correlate.ts";
import { BOX, putInBox } from "./sealed.ts";
import type { PlayedCall, PlayedTry } from "./sealed.ts";

// What is used of Playwright. It is the one of the project, so its own types are not here.
interface TestInfo {
  file: string;
  retry: number;
  repeatEachIndex: number;
  status?: string;
  errors: { message?: string; stack?: string }[];
}
interface Playwright {
  test: { info: () => TestInfo };
  request: { newContext: unknown };
}
interface HeardCall extends Omit<PlayedCall, "body" | "isWhole"> {
  response: IncomingMessage;
  chunks: Buffer[] | null;
}
interface Heard {
  info: TestInfo;
  calls: HeardCall[];
}

// For all answers of one try together. Far more than a chain of API calls has, and little enough to keep in memory.
const MAX_BYTES = 32 * 1024 * 1024;

const pairsOf = (raw: string[]): PlayedCall["headers"] =>
  raw.flatMap((name, index) =>
    index % 2 === 0 ? [{ name, value: raw[index + 1] ?? "" }] : []
  );
const bytesOf = (calls: HeardCall[]): number =>
  calls.reduce((sum, { chunks, size }) => sum + (chunks ? size : 0), 0);

/** Keeps the bytes of `response` as they come, and lets them through. */
const hear = (
  calls: HeardCall[],
  request: ClientRequest,
  response: IncomingMessage
): void => {
  const call: HeardCall = {
    method: request.method,
    url: `${request.protocol}//${String(request.getHeader("host") ?? request.host)}${request.path}`,
    status: response.statusCode ?? 0,
    headers: pairsOf(response.rawHeaders),
    size: 0,
    response,
    chunks: [],
  };
  calls.push(call);
  const { push } = response;
  response.push = (chunk: unknown, encoding?: BufferEncoding): boolean => {
    if (Buffer.isBuffer(chunk)) {
      call.size += chunk.length;
      call.chunks?.push(chunk);
      if (bytesOf(calls) > MAX_BYTES) {
        call.chunks = null;
      }
    }
    return push.call(response, chunk, encoding);
  };
};

/** What Node tells of an answer whose head has come. */
const isAnswered = (
  message: unknown
): message is { request: ClientRequest; response: IncomingMessage } =>
  isObject(message) &&
  message.request instanceof ClientRequest &&
  message.response instanceof IncomingMessage;

const hasPassed = ({ info }: Heard): boolean =>
  info.status === "passed" || info.status === "skipped";
const toTry = ({ info, calls }: Heard): PlayedTry => ({
  file: info.file,
  retry: info.retry,
  repeat: info.repeatEachIndex,
  status: String(info.status),
  errors: info.errors.map(({ message = "", stack = "" }) => ({
    message,
    stack,
  })),
  calls: hasPassed({ info, calls })
    ? []
    : calls.map(({ response, chunks, ...call }) => ({
        ...call,
        body: chunks && Buffer.concat(chunks).toString("base64"),
        isWhole: response.complete,
      })),
});

/** Starts to listen. Playwright makes a request context for each test, and asks for this function to do so: that is where a try begins. */
export const watch = ({ test, request }: Playwright): void => {
  const { [BOX]: address } = process.env;
  if (address === undefined) {
    return;
  }
  let heard: Heard[] = [];
  const { newContext } = request;
  const begin = (): void => {
    const info = test.info();
    if (heard.at(-1)?.info !== info) {
      // What a test that passed has heard is not needed any more.
      heard = [
        ...heard.map((one) => (hasPassed(one) ? { ...one, calls: [] } : one)),
        { info, calls: [] },
      ];
    }
  };
  Object.defineProperty(request, "newContext", {
    configurable: true,
    get: () => {
      try {
        begin();
      } catch {
        // Asked for outside of a test.
      }
      return newContext;
    },
  });
  subscribe("http.client.response.finish", (message) => {
    const calls = heard.at(-1)?.calls;
    if (calls !== undefined && isAnswered(message)) {
      hear(calls, message.request, message.response);
    }
  });
  process.on("exit", () => {
    // A try that passed counts only after one that did not.
    const tries = heard.filter((one) => !hasPassed(one) || one.info.retry > 0);
    if (tries.length > 0) {
      try {
        putInBox(address, tries.map(toTry));
      } catch {
        // The run itself is not hurt. `qadaddy run` sees that there is nothing, and says so.
      }
    }
  });
};

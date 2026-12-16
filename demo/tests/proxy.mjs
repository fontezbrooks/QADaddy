// Small servers for the spec files: one that answers as a test says, and one that stands before the demo site and
// changes its answers.
import { readdirSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { join } from 'node:path';

/** Starts a server for `handle(call, response)` and returns its address, the calls it got, and `stop`. */
export async function listen(handle) {
  const received = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const call = { method: request.method, url: request.url, headers: request.headers, body: Buffer.concat(chunks).toString() };
    received.push(call);
    handle(call, response);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const stop = () => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  });
  return { base: `http://127.0.0.1:${server.address().port}`, received, stop };
}

/** A proxy in front of `site` that passes each JSON answer through `change(call, json)`, and a page or a script as it is. `answers` are the JSON texts and the cookies it gave. */
export async function changedSite(site, change) {
  const { hostname, port, host } = new URL(site.base);
  const answers = [];
  const proxy = await listen((call, response) => {
    // The site trusts its own address only.
    const headers = { ...call.headers, host, 'accept-encoding': 'identity', ...(call.headers.origin ? { origin: site.base } : {}) };
    const forwarded = httpRequest({ hostname, port, path: call.url, method: call.method, headers }, async (answer) => {
      const chunks = [];
      for await (const chunk of answer) chunks.push(chunk);
      const { 'content-length': ignored, 'transfer-encoding': alsoIgnored, ...kept } = answer.headers;
      const isJson = /json/.test(kept['content-type'] ?? '');
      const body = isJson ? JSON.stringify(change(call, JSON.parse(Buffer.concat(chunks).toString()))) : Buffer.concat(chunks);
      answers.push(...(isJson ? [body] : []), ...(kept['set-cookie'] ?? []));
      response.writeHead(answer.statusCode, kept).end(body);
    });
    forwarded.end(call.body);
  });
  return { ...proxy, answers };
}

/** The paths of all files in a folder and the folders in it. */
export const filesUnder = (folder) => readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));

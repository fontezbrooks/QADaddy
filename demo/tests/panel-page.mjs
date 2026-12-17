// What the tests of the panel share: the Chromium they use, and a server for the files of the extension.
// The tests are skipped when there is no Chromium:   npx playwright-core install chromium   or set CHROMIUM.
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

// What Chrome loads. `npm test` builds it first; to run one file alone, run `npm run build` in the root after a change there.
const EXTENSION_DIR = fileURLToPath(new URL('../../dist/extension', import.meta.url));
export const FIXTURES_DIR = fileURLToPath(new URL('../../extension/test/fixtures', import.meta.url));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript' };

export const executablePath = process.env.CHROMIUM ?? chromium.executablePath();
export const skip = existsSync(executablePath) ? false : `no Chromium at ${executablePath}`;

/** Starts a server for `handler` on a free port. Returns its address and a function that stops it. */
export async function serve(handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const stop = () => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  });
  return { base: `http://127.0.0.1:${server.address().port}`, stop };
}

/** Serves the built folder of the extension as it is, so panel.html runs as a page. */
export const serveExtension = () => serve((request, response) => {
  const file = join(EXTENSION_DIR, normalize(new URL(request.url, 'http://x').pathname));
  if (!file.startsWith(EXTENSION_DIR) || !existsSync(file)) {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
});

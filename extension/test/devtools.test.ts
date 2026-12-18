// The page that adds the panel to DevTools, as the build gives it to Chrome. It loads its script as a classic one, in which
// an `import` or an `export` is a syntax error: then there is no QADaddy tab, and nothing says why.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

import { get, parse, stringOf } from "./helpers.ts";

const BUILT = new URL("../../dist/extension/", import.meta.url);

test("the built DevTools page adds the QADaddy panel, with a page that exists", () => {
  const page = stringOf(
    get(
      parse(readFileSync(new URL("manifest.json", BUILT), "utf-8")),
      "devtools_page"
    ),
    "the DevTools page"
  );
  const html = readFileSync(new URL(page, BUILT), "utf-8");
  const added: string[][] = [];
  const chrome = {
    devtools: {
      panels: {
        create: (...values: string[]) => {
          added.push(values);
        },
      },
    },
  };

  const scripts = [
    ...html.matchAll(/<script src="(?<src>[^"]+)"><\/script>/gu),
  ].map(([, src = ""]) => src);
  for (const src of scripts) {
    runInNewContext(readFileSync(new URL(src, BUILT), "utf-8"), { chrome });
  }

  assert.deepEqual(added, [["QADaddy", "", "panel.html"]]);
  assert.ok(existsSync(new URL("panel.html", BUILT)));
});

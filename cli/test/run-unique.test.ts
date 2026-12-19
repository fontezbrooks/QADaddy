// The command line follows the ticks of the panel for the typed values. The real runs are in demo/tests/cli-twice.spec.ts.

import assert from "node:assert/strict";
import { test } from "node:test";

import { NAME, call } from "../../extension/test/unique-shared.ts";
import { cli, makeProject, saved, write } from "./tool.ts";

const FILE = "room.har.json";
const entries = [call(1, "POST", "/rooms", { body: { name: NAME } })];
const project = (uniqueValues: string[]): string => {
  const folder = makeProject();
  write(folder, FILE, saved({ entries, uniqueValues }));
  return folder;
};
const generate = async (
  uniqueValues: string[],
  format: string
): Promise<string> => {
  const { code, stdout, stderr } = await cli(
    ["generate", FILE, "--format", format],
    { cwd: project(uniqueValues) }
  );
  assert.equal(code, 0, stderr);
  return stdout;
};

for (const format of ["playwright", "typescript", "bash"]) {
  test(`generate --format ${format} follows the ticks in the file, and without one prints the same as before`, async () => {
    const [plain, ticked, unknown] = await Promise.all(
      [[], [NAME], ["nowhere"]].map((values) => generate(values, format))
    );

    assert.match(String(ticked), /Board room \$\{ENDING\}/u);
    assert.doesNotMatch(String(plain), /ENDING/u);
    assert.equal(unknown, plain);
  });
}

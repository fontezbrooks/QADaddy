// "Reload and record" in the panel (panel-network.ts): it starts a recording without the calls of the page that is open, and only then loads
// the page again, so that the listener records its load from the first call.

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { reloadAndRecord } from "../panel-network.ts";

const steps: string[] = [];

const withChrome = (): void => {
  Object.assign(globalThis, {
    chrome: {
      devtools: {
        inspectedWindow: {
          reload: () => {
            steps.push("reload");
          },
        },
      },
    },
  });
};

afterEach(() => {
  steps.length = 0;
  Reflect.deleteProperty(globalThis, "chrome");
});

test("the recording starts without the earlier calls, and the page reloads after it started", () => {
  withChrome();

  reloadAndRecord((withEarlier) => {
    steps.push(`start ${withEarlier ? "with" : "without"} earlier calls`);
    return true;
  });

  assert.deepEqual(steps, ["start without earlier calls", "reload"]);
});

test("the page is not reloaded when the recording did not start, such as with a wrong timer", () => {
  withChrome();

  reloadAndRecord(() => false);

  assert.deepEqual(steps, []);
});

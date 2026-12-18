import { defineConfig } from "oxlint";
import core from "ultracite/oxlint/core";

export default defineConfig({
  env: core.env,
  extends: [core],
  ignorePatterns: core.ignorePatterns,
  // The only exceptions. Every other rule is on for these files too.
  overrides: [
    {
      files: ["**/test/**/*.ts", "**/tests/**/*.ts"],
      rules: {
        // Steps in a page, programs and calls that build on each other run one after the other.
        "no-await-in-loop": "off",
        // Tests made from a list read what is set once, before the tests.
        "no-loop-func": "off",
      },
    },
    {
      files: [
        "extension/lib/recorder.ts",
        "extension/lib/recorder-elements.ts",
        "extension/lib/recorder-locators.ts",
      ],
      rules: {
        // They are sent to the page as text, so each function has to hold all it uses.
        "unicorn/consistent-function-scoping": "off",
        // They follow the steps in which Playwright finds a name.
        complexity: "off",
        // innerText leaves hidden parts out, and textContent does not.
        "unicorn/prefer-dom-node-text-content": "off",
      },
    },
  ],
});

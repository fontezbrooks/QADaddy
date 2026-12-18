import { defineConfig } from "oxfmt";
import ultracite from "ultracite/oxfmt";

// Files that must stay byte for byte as they are. Each one needs a reason.
const KEEP_AS_IS = [
  // Recordings that the tests read.
  "extension/test/fixtures",
  // A saved file that a test opens, saves again and compares byte for byte.
  "extension/test/saved",
  // The recorded hashes of the scripts that QADaddy writes.
  "extension/test/baseline.json",
  "extension/test/script-hashes.json",
  // Written by `npm run db:generate` (drizzle-kit).
  "demo/drizzle",
  // Copied from the Ultracite repository. skills-lock.json has its hash.
  ".agents/skills",
];

export default defineConfig({
  ...ultracite,
  ignorePatterns: [...ultracite.ignorePatterns, ...KEEP_AS_IS],
});

// What the tests of the Playwright test share.

import { correlate } from "../lib/correlate.ts";
import { generatePlaywright } from "../lib/playwright.ts";
import type { Step } from "../lib/types.ts";

export const API = "https://api.example.com";
export const APP = "https://app.example.com";
export const ID = "room-77aa01bc9d";
export const JSON_TYPE = { name: "Content-Type", value: "application/json" };

export const generate = (
  steps: Step[],
  options?: { redact?: boolean; skipFields?: string[] }
): string => generatePlaywright(steps, correlate(steps).links, options);

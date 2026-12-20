// What the tests of `qadaddy run --browser --accessibility` share: small pages, the tool run on them, and the file with the known problems.

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { get, listOf, parse } from "../../extension/test/helpers.ts";
import { html } from "./browser-project.ts";
import { listen } from "./proxy.ts";
import type { Listening } from "./proxy.ts";
import { runBrowser } from "./visual-shared.ts";
import type { Ended } from "./visual-shared.ts";

export const ACCEPT = "--accept-problems";
/** A field without a label, and the same one with a label. */
export const FIELD = '<form><input type="text" name="room"></form>';
export const GOOD_FIELD =
  '<form><label>Room <input type="text" name="room"></label></form>';
/** A button without a name. */
export const ICON = "<button><svg></svg></button>";

// Else axe finds that they are too small to be touched.
const LARGE =
  "<style>button, input { min-width: 40px; min-height: 40px; margin: 8px }</style>";

/** A page with a title, a language and a button "Save", and nothing that axe finds. */
export const pageOf = (content: string, head = ""): string =>
  `<html lang="en"><head><title>Rooms</title>${LARGE}${head}</head><body><main><h1>Rooms</h1>${content}<button>Save</button></main></body></html>`;

/** A site that answers each address with the page that `contentOf` gives for it at that time. */
export const siteOf = (
  contentOf: (url: string) => string
): Promise<Listening> =>
  listen((call, response) => html(response, contentOf(call.url)));

/** Runs the tool with --accessibility on rooms.har.json. */
export const check = (
  folder: string,
  { base }: Pick<Listening, "base">,
  args: string[] = [],
  env: NodeJS.ProcessEnv = {}
): Promise<Ended> =>
  runBrowser(folder, ["--accessibility", "rooms.har.json", ...args], {
    BASE_URL: base,
    ...env,
  });

const fileIn = (folder: string): string =>
  path.join(folder, "rooms.har.json-accessibility.json");
/** The text of the file with the known problems, or null when there is none. */
export const knownText = (folder: string): string | null =>
  existsSync(fileIn(folder)) ? readFileSync(fileIn(folder), "utf-8") : null;
/** The known problems as [page, rule, place, count]. */
export const knownIn = (folder: string): unknown[][] =>
  listOf(get(parse(String(knownText(folder))), "problems"), "problems").map(
    (problem) =>
      ["page", "rule", "place", "count"].map((name) => get(problem, name))
  );

/** The problems that Playwright printed as new, as [page, rule, place]. */
export const newIn = ({ stdout }: Ended): string[][] =>
  stdout
    .split("New accessibility problems on the page ")
    .slice(1)
    .flatMap((part) => {
      const page = part.slice(0, part.indexOf(":\n"));
      return [
        ...part.matchAll(
          /^ *(?<rule>[a-z-]+): .*\n *https:\/\/dequeuniversity\.com\/\S+\n *(?<place>.*)$/gmu
        ),
      ].map(([, rule = "", place = ""]) => [page, rule, place]);
    });

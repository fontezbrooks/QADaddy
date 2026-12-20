// The pictures of `qadaddy run --browser --visual`: where those of a recording lie, what Playwright is told about it, and what the tool
// says after the run. Playwright takes, compares and writes them. The tool itself writes none, and it removes none.

import {
  accessSync,
  constants,
  existsSync,
  readdirSync,
  statSync,
} from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

const BROWSERS = ["chromium", "firefox", "webkit"];
const LOOK = "before you commit it, because personal data can be in it.";
/** The style that a person writes to cover what the tool cannot know, such as a clock. */
const STYLE = "cover.css";

/** A recording with the name of its test and the names of its pictures. */
export interface Pictured {
  file: string;
  name: string;
  pictures: string[];
}
/** A run with pictures: `projects` for the config of Playwright, its `options`, and what to say when it has ended. */
export interface PictureRun {
  projects: object[];
  options: string[];
  tell: (command: string) => string[];
}

const folderOf = (file: string): string => `${path.normalize(file)}-pictures`;

/** The browsers that `options` ask for, and the other options: beside projects Playwright refuses --browser. */
const takeBrowsers = (
  options: string[]
): { browsers: string[]; isNamed: boolean; rest: string[] } => {
  const { tokens } = parseArgs({
    args: options,
    options: { browser: { type: "string" } },
    strict: false,
    tokens: true,
  });
  const asked = tokens.find(
    (token) => token.kind === "option" && token.name === "browser"
  );
  if (asked?.kind !== "option") {
    return { browsers: ["chromium"], isNamed: false, rest: options };
  }
  const { index, inlineValue, value } = asked;
  const browsers = BROWSERS.filter((name) =>
    ["all", name].includes(`${value}`)
  );
  if (browsers.length === 0) {
    throw new Error(`Use --browser with ${BROWSERS.join(", ")} or all.`);
  }
  return {
    browsers,
    isNamed: true,
    rest: options.toSpliced(index, inlineValue === true ? 1 : 2),
  };
};

const nearest = (folder: string): string =>
  existsSync(folder) ? folder : nearest(path.dirname(folder));

/** Throws when Playwright could not write the pictures that are still missing. Else a run would end with a fault in the middle. */
const checkFolder = (
  { file, pictures }: Pictured,
  browsers: string[]
): void => {
  // Playwright fills in words such as {platform}, also in the name of a folder.
  const word = /\{[^{}]*\}/u.exec(file)?.[0];
  if (word !== undefined) {
    throw new Error(
      `${file}: Playwright would replace ${word} in the path of the pictures. Rename it.`
    );
  }
  const folder = folderOf(file);
  const isWhole = browsers.every((browser) =>
    pictures.every((picture) =>
      existsSync(
        path.join(
          folder,
          picture.replace(/\.png$/u, `-${browser}-${process.platform}.png`)
        )
      )
    )
  );
  if (isWhole) {
    return;
  }
  const place = nearest(path.resolve(folder));
  try {
    if (!statSync(place).isDirectory()) {
      throw new Error("not a folder");
    }
    // A folder takes a new file only when it may also be entered.
    accessSync(place, constants.W_OK);
    accessSync(place, constants.X_OK);
  } catch (error) {
    throw new Error(`${folder}: The pictures cannot be written there.`, {
      cause: error,
    });
  }
};

/** When each picture in a folder was written, by its path. */
const picturesIn = (folder: string): Map<string, number> =>
  new Map(
    (existsSync(folder) ? readdirSync(folder, { recursive: true }) : [])
      .map((name) => path.join(folder, String(name)))
      .filter((file) => file.endsWith(".png"))
      .map((file) => [file, statSync(file).mtimeMs])
  );

/** A line that begins with the number of `files`, in the words for one or for more, and a line for each. None when there are none. */
const told = (files: string[], one: string, more: string): string[] =>
  files.length === 0
    ? []
    : [
        `${files.length} ${files.length === 1 ? one : more}`,
        ...files.map((file) => `  ${file}`),
      ];
const ENDINGS =
  "The old one ends with -expected.png, the new one with -actual.png and the difference with -diff.png:";

/** The run of `tests` with pictures. `results` is the folder for what Playwright keeps of a failed test, and `home` that of the config. */
export const pictureRun = (
  tests: Pictured[],
  given: string[],
  { home, results }: { home: string; results: string }
): PictureRun => {
  const { browsers, isNamed, rest } = takeBrowsers(given);
  for (const test of tests) {
    checkFolder(test, browsers);
  }
  const fromHome = (file: string): string => path.relative(home, file);
  const projects = tests.flatMap(({ file, name }) =>
    browsers.map((browserName) => {
      const folder = folderOf(file);
      const style = path.join(folder, STYLE);
      return {
        ...(isNamed ? { name: browserName } : {}),
        testMatch: name,
        snapshotPathTemplate: path.join(
          fromHome(folder),
          `{arg}-${browserName}-{platform}{ext}`
        ),
        use: { browserName },
        ...(existsSync(style)
          ? { expect: { toHaveScreenshot: { stylePath: fromHome(style) } } }
          : {}),
      };
    })
  );

  const baselines = (): Map<string, number> =>
    new Map(tests.flatMap(({ file }) => [...picturesIn(folderOf(file))]));
  const before = baselines();
  const shownBefore = picturesIn(results);
  const tell = (command: string): string[] => {
    const now = baselines();
    const added = [...now.keys()].filter((file) => !before.has(file));
    const replaced = [...before.keys()].filter(
      (file) => now.has(file) && now.get(file) !== before.get(file)
    );
    const shown = picturesIn(results);
    const different = [...shown.keys()].filter(
      (file) =>
        file.endsWith("-diff.png") && shown.get(file) !== shownBefore.get(file)
    );
    return [
      ...told(
        added,
        `new picture, with nothing to compare it with yet. Look at it ${LOOK} The next run compares with it.`,
        `new pictures, with nothing to compare them with yet. Look at each ${LOOK} The next run compares with them.`
      ),
      ...told(
        replaced,
        `picture replaced. Look at it ${LOOK}`,
        `pictures replaced. Look at each ${LOOK}`
      ),
      ...told(
        different,
        `picture looks different. ${ENDINGS}`,
        `pictures look different. ${ENDINGS}`
      ),
      ...(different.length === 0
        ? []
        : [`Is the new look right? Then take it over with: ${command}`]),
    ];
  };
  return { projects, options: rest, tell };
};

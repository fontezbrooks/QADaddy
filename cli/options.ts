// The options of `generate` and `run` that go together, checked before anything is read or written.

/** Throws when something is asked for that needs a page, together with a test that opens none. */
export const checkExtras = (
  { visual, accessibility }: { visual: boolean; accessibility: boolean },
  isBrowser: boolean,
  option: string
): void => {
  if (visual && !isBrowser) {
    throw new Error(
      `--visual compares pictures of the pages, so it goes with ${option} only.`
    );
  }
  if (accessibility && !isBrowser) {
    throw new Error(
      `--accessibility looks for problems on the pages, so it goes with ${option} only.`
    );
  }
};

/** The kind of test that the options of a run ask for. Throws when they do not go together. */
export const testFormat = (chosen: {
  browser: boolean;
  refusals: boolean;
  twice: boolean;
  visual: boolean;
  accessibility: boolean;
  "accept-problems": boolean;
}): "playwright" | "browser" | "refusals" => {
  const { browser, refusals, twice } = chosen;
  if (browser && refusals) {
    throw new Error("Use --browser or --refusals, not both.");
  }
  if (twice && (browser || refusals)) {
    throw new Error(
      `--twice runs the API test, so it cannot be used with --${browser ? "browser" : "refusals"}.`
    );
  }
  checkExtras(chosen, browser, "--browser");
  if (chosen["accept-problems"] && !chosen.accessibility) {
    throw new Error(
      "--accept-problems writes down what --accessibility finds, so it goes with --accessibility only."
    );
  }
  const apiFormat = refusals ? "refusals" : "playwright";
  return browser ? "browser" : apiFormat;
};

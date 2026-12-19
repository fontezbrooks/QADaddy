# Run recordings from the command line

`qadaddy` is a small command line tool in this repo. It turns saved recordings into scripts and runs them, without the panel: as API tests, or as clicks in a browser. It needs Node 22 or newer. It is [on npm](https://www.npmjs.com/package/qadaddy).

> [!IMPORTANT]
> `--browser`, `--refusals` and the formats `browser` and `refusals` need version 0.2.0 or newer. `--twice` and the format `k6` need a version newer than 0.2.0. `npm ls qadaddy` shows the version you have, and `npm install -D qadaddy@latest` gets the newest one.

1. Install it with Playwright, in the project that will hold the tests. API tests need no browser:

   ```sh
   cd ~/my-project
   npm install -D qadaddy @playwright/test
   ```

   In a new folder, run `npm init -y` first, and put `node_modules/` into its `.gitignore`. To install without npm's registry, see [Without npm](#without-npm).

2. Put your [saved recordings](outputs.md#save-it-for-later) into a folder of the project:

   ```sh
   mkdir -p recordings
   mv ~/Downloads/localhost-3000.har.json recordings/rooms.har.json
   ```

3. Start the site the recording was made on, and run them all:

   ```sh
   QADADDY_PASSWORD='demo-password' npx qadaddy run recordings/*.har.json
   ```

Each recording is one test. The command ends with Playwright's exit code: 0 when all pass, 1 when one fails. When the command itself is wrong, it starts nothing, says why in one line and ends with 2.

- **Another address:** set `BASE_URL`, for example `BASE_URL='https://staging.example.com'`, without a slash at the end.
- **In a browser:** `--browser` repeats the recorded [clicks](outputs.md#as-a-browser-test) instead of the calls alone. Install the browser once:

  ```sh
  npx playwright install chromium
  QADADDY_PASSWORD='demo-password' npx qadaddy run --browser recordings/*.har.json
  ```

  A file without clicks ends it with 2, and so does a value that is not set, such as `QADADDY_PASSWORD`, or a missing browser. Then nothing is started.

- **What must be refused:** `--refusals` runs the [refusal test](outputs.md#as-a-refusal-test). It sends calls that should be refused, so use a test system only, with accounts made for testing:

  ```sh
  QADADDY_PASSWORD='demo-password' QADADDY_EMAIL_2='second@example.com' QADADDY_PASSWORD_2='...' npx qadaddy run --refusals recordings/*.har.json
  ```

  Without `QADADDY_EMAIL_2` and `QADADDY_PASSWORD_2` it says what it did not test. With the same account twice it ends with 2.

- **Can it run again:** `--twice` runs the API tests, waits for the end, and runs them once more from the start. It names each step that passed the first time and failed the second. Both runs create their records, so use a test system only:

  ```sh
  QADADDY_PASSWORD='demo-password' npx qadaddy run --twice recordings/*.har.json
  ```

  On the demo site, a guest who accepts an invite twice gets this:

  ```text
  qadaddy: recordings/invite.har.json: Step 5, POST /api/rooms/*/invites/*/accept, works once: the second run got 409. Usually it sends a value that must be new each time, or uses something that works only once. Record it again so that an earlier step makes what it needs, or set the test system back before each run. The step after it was not tried a second time: the test stops at the first step that fails.
  ```

  When the value is a name that must be unique, a tick next to it under **Typed values** in the panel repairs the step: save the recording again, and [each run sends a new name](../extension/README.md#unique-test-data). Calls marked with **Use as clean-up** run at the end of [each of the two runs](../extension/README.md#clean-up-after-a-run).

  It ends with 0 only when every recording that ran passed both times. A second run that gets no answer, hits the time limit or gets a 408, 429 or 5xx ends with 1 too, and is not called "works once". A recording that fails already the first time is not run again: an invite that you accepted while you recorded is used up, so set the test system back first. `--twice` cannot be used with `--browser` or `--refusals`.

- **Another database:** a room that was there before the recording has a variable at the top of the browser test, such as `QADADDY_ROOM_ID`. Set it to the id of a room in that database. Without it the test looks for the recorded one.
- **Variables:** each recording asks for the ones it needs, such as `QADADDY_PASSWORD`. All recordings of one command read the same ones, so two accounts need two commands, one after the other.
- **The names begin with `QADADDY_`,** so that a test never sends something else your computer has set, such as a `GITHUB_TOKEN`. Scripts and tests you already have keep working as they are, with the old names without `QADADDY_`. A script you make new, a `qadaddy run` and the secrets of a workflow need the new names: put `QADADDY_` in front of each name you set today, but not of `BASE_URL`. An older version of `qadaddy` asks for the old names, and its message says which.
- **Options for Playwright** go after `--`:

  ```sh
  QADADDY_PASSWORD='demo-password' npx qadaddy run recordings/*.har.json -- --reporter=junit
  ```

- **Only the script:** `generate` prints it, as a Playwright test or in another format. It is the text the panel shows with **Redact secrets** on:

  ```sh
  npx qadaddy generate recordings/rooms.har.json > chain.spec.ts
  npx qadaddy generate recordings/rooms.har.json --format bash > chain.sh
  npx qadaddy generate recordings/rooms.har.json --format k6 > load.ts
  ```

  The formats are `playwright`, `typescript`, `bash`, `browser`, `refusals` and `k6`. The last one is a [load test](outputs.md#as-a-load-test), for a test system only. `qadaddy run` does not start it: k6 does, with `k6 run load.ts`.

`run` writes the tests into a folder `.qadaddy/` next to your `package.json`, which git ignores. The settings of your own `playwright.config.ts` are not used. What is in the folder is in [extension/README.md](../extension/README.md#what-the-command-line-tool-writes).

## On every push

Commit `package.json`, `package-lock.json` and the recordings. `npm ci` in the file below then installs the same version of `qadaddy` as you have.

This file, saved as `.github/workflows/api-tests.yml`, runs the recordings with GitHub Actions on each push:

```yaml
name: API tests
on: push
jobs:
  api:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      - run: npm ci
      - run: npx qadaddy run recordings/*.har.json
        env:
          BASE_URL: ${{ vars.BASE_URL }}
          QADADDY_PASSWORD: ${{ secrets.QADADDY_PASSWORD }}
```

For the browser tests, save this as `.github/workflows/browser-tests.yml`. The step before the run installs the browser and what it needs on Linux:

```yaml
name: Browser tests
on: push
jobs:
  browser:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      - run: npm ci
      - run: npx playwright install --with-deps chromium
      - run: npx qadaddy run --browser recordings/*.har.json
        env:
          BASE_URL: ${{ vars.BASE_URL }}
          QADADDY_PASSWORD: ${{ secrets.QADADDY_PASSWORD }}
```

Both values must be set. Without `BASE_URL` the run fails with `Invalid URL`. Set them in the repository under **Settings**, **Secrets and variables**, **Actions**: `QADADDY_PASSWORD` as a secret and `BASE_URL` as a variable. `BASE_URL` has to be an address that GitHub can reach, so not `localhost`, and a test system, because each run creates real records. With **Use as clean-up** [it deletes them again](../extension/README.md#clean-up-after-a-run).

These workflows have not run on GitHub yet. Their commands were tried in a clean folder on a Mac, except `--with-deps`, which is for Linux.

## Without npm

The tool also installs from one file, for example to try a version that is not published yet. Run `npm ci` and then `npm pack` in the root of this repo. It builds the tool and makes `qadaddy-0.2.0.tgz`. Copy that file into your project and install it there:

```sh
cp ~/QADaddy/qadaddy-0.2.0.tgz .
npm install -D @playwright/test ./qadaddy-0.2.0.tgz
```

Commit the file too, or `npm ci` cannot find it. If your `.gitignore` has `*.tgz` in it, add it with `git add -f qadaddy-0.2.0.tgz`.

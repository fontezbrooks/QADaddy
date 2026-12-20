# Run recordings from the command line

`qadaddy` is a small command line tool in this repo. It turns saved recordings into scripts and runs them, without the panel: as API tests, or as clicks in a browser. It needs Node 22 or newer. It is [on npm](https://www.npmjs.com/package/qadaddy).

> [!IMPORTANT]
> `--browser`, `--refusals` and the formats `browser` and `refusals` need version 0.2.0 or newer. `--twice`, the format `k6`, `qadaddy ci` and the file for an AI tool need a version newer than 0.2.0. `npm ls qadaddy` shows the version you have, and `npm install -D qadaddy@latest` gets the newest one.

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

- **Find the calls of a build:** with `--build-label` the TypeScript script sends the number of the build in the header `X-Build`, so that you can look for it in the log of the server. It reads the number from `BUILD_NUMBER`, which Jenkins and others set by themselves:

  ```sh
  npx qadaddy generate recordings/rooms.har.json --format typescript --build-label > chain.mts
  ```

  When `BUILD_NUMBER` is set, `qadaddy run` also writes `qadaddy-last-run.json`, with the number and the recordings it played. A later step of the pipeline can read it.

`run` writes the tests into a folder `.qadaddy/` next to your `package.json`, which git ignores. The settings of your own `playwright.config.ts` are not used. What is in the folder is in [extension/README.md](../extension/README.md#what-the-command-line-tool-writes).

## When a test fails

`qadaddy run` writes one file for each recording that failed, with what it knows about the failure, and prints one line with the path. The file is for the AI tool you use, such as Claude Code.

1. Run the recordings. One fails:

   ```text
   qadaddy: recordings/rooms.har.json failed. For the AI tool that you use, .qadaddy/rooms.failure.md holds what is known about it. Read it before you pass it on: personal data can be in it.
   ```

2. Read the file. What looks like a secret is replaced by a stand-in, but [personal data stays, and a secret can be missed](../extension/README.md#the-file-for-an-ai-tool).
3. Give it to your AI tool, best in the folder with the code of the API:

   ```text
   Read .qadaddy/rooms.failure.md and do what it says under "Your task".
   ```

The file asks the tool to name the cause before it changes anything. There are three:

| Cause | What to do |
| --- | --- |
| The API was changed on purpose | Record the calls again |
| The API is broken | Repair the API |
| The recording is out of date: a record is gone, a name is taken | Record the calls again, or [tick the name](../extension/README.md#unique-test-data) |

Do not let it change the test in `.qadaddy/`: the next run makes that file again from the recording.

`qadaddy` calls no AI itself, needs no key for one and sends the file nowhere. A run that passes writes no file. The next run removes the one of the run before, so copy it if you want to keep it. `--browser`, `--refusals` and `--twice` write none. For a browser test, Playwright has [agents of its own](https://playwright.dev/docs/test-agents). In the workflow of `qadaddy ci` the file is written too and is gone with the job: it is not uploaded.

## On every push

1. Write the workflow for GitHub Actions, in the repository that holds the recordings:

   ```sh
   npx qadaddy ci recordings/*.har.json
   ```

   It writes `.github/workflows/qadaddy.yml` and prints what the tests read:

   ```text
   Wrote .github/workflows/qadaddy.yml. It runs on each push, each day at 05:17 UTC and by hand:
     API test: recordings/rooms.har.json

   Set this on GitHub first, in the repository under Settings, Secrets and variables, Actions:
     Variable BASE_URL (recorded as http://localhost:3000)
     Secret   QADADDY_PASSWORD
   BASE_URL is the address of a test system that GitHub can reach, without a slash at the end. Each run makes real records there.

   Then commit .github/workflows/qadaddy.yml, package.json, package-lock.json and the recordings.
   ```

2. Set these values on GitHub. The command does not do it: it sends nothing.
3. Commit the files. `npm ci` in the workflow then installs the same version of `qadaddy` as you have.

It never writes over a file. When the workflow is there already, it changes nothing and ends with 2. To add a recording later, add its line and its variables by hand, or move the file away and run the command again. A recording outside the repository is refused, because GitHub would not have it.

**When it runs.** On each push, once a day, and by hand with **Run workflow** under **Actions**. It has no run for pull requests from forks, which get no secrets.

- The time of day is the line `cron` in the file, in UTC: first the minute, then the hour. GitHub can be late, mostly at the start of an hour.
- The daily run and the button work only when the file is on the default branch. In a public repository GitHub stops the daily run after 60 days without activity.
- A push by Dependabot gets no secrets of Actions, so its run stops and names them. Set them under **Dependabot** too, or take its branches out: `push: { branches-ignore: ["dependabot/**"] }`.

**What it runs.** The API test, and the browser test as a job of its own when a recording has clicks in it. One run at a time, and the browser test after the API test, because they use the same test system.

- **A value that is not set:** the job names it and sends nothing.
- **Records:** each run creates them, also the daily one. The command says how many stay behind, as far as the recording shows it. Calls with the mark **Use as clean-up** [delete them again](../extension/README.md#clean-up-after-a-run), but only in the API test.
- **Two recordings that count their addresses in another order,** such as one of a page with its API elsewhere and one of the page alone, cannot share a job. The command says so and writes nothing. Write the workflow for one of them, and copy a job for the other.
- **A variable that a test can do without,** such as `QADADDY_ROOM_ID` in a browser test, is not in the file. Add it under `env:`, next to the others.
- **A recording that begins after the sign-in** needs a live session in `QADADDY_COOKIE`, and that one runs out. Record from the sign-in page.

**After a failure.** The summary of the run names the test and the step, with what came back. It is not shown at a line of your code, because the test file is made new in each run and is not in the repository. The results are also kept for 7 days as a JUnit file, under **Artifacts**.

> [!WARNING]
> The JUnit file holds what the run prints, so also the server's answer to a call it refused. Everyone who can read the repository can download it. When the repository is public, that is everyone who is signed in to GitHub.

**The HTML report** is not uploaded, because it can hold the headers of a call that got no answer, cookies and tokens too. To have it all the same, in a private repository, write `--reporter=list,github,junit,html` in the job, copy its last step, and change two lines in the copy. When the project is in a folder of the repository, that folder goes in front, as in `shop/playwright-report/`:

```yaml
name: report
path: playwright-report/
```

**Add the other checks.** They are not in the file, because they send calls that should be refused, or many more calls:

- **`--refusals`:** copy the job `api`. In the copy, change `api` in the first line to `refusals`, and `api-test` to `refusals-test` in all three places. Put `--refusals` behind `npx qadaddy run`, and the second account under `env:`. A line `needs: api`, or `needs: browser` when there is that job, lets it wait for its turn.

  ```yaml
  QADADDY_EMAIL_2: ${{ secrets.QADADDY_EMAIL_2 }}
  QADADDY_PASSWORD_2: ${{ secrets.QADADDY_PASSWORD_2 }}
  ```

- **`--twice`:** put it behind `npx qadaddy run` in the job `api`. Each run then creates its records twice. The JUnit file is the one of the second run.
- **The [load test](outputs.md#as-a-load-test)** is better started by hand: on each push it would make many records.

**With tests of your own.** There is no `playwright.config.ts` in what the command writes: `qadaddy run` does not use one. When you keep the tests as files instead, with `generate`, these lines in your own config do the same as `qadaddy run`. Two tests then never use the test system at the same time, and no trace holds the password:

```ts
workers: 1,
use: { trace: "off" },
```

Workflows that you copied from an older version of this page (`api-tests.yml`, `browser-tests.yml`) run the same tests a second time. Remove them.

The written workflow ran on GitHub on 19 and 20 December 2026, with the [demo site](../demo/README.md) started in each job: on a push, by hand and once by its schedule, 19 minutes late.

## Without npm

The tool also installs from one file, for example to try a version that is not published yet. Run `npm ci` and then `npm pack` in the root of this repo. It builds the tool and makes `qadaddy-0.2.0.tgz`. Copy that file into your project and install it there:

```sh
cp ~/QADaddy/qadaddy-0.2.0.tgz .
npm install -D @playwright/test ./qadaddy-0.2.0.tgz
```

Commit the file too, or `npm ci` cannot find it. If your `.gitignore` has `*.tgz` in it, add it with `git add -f qadaddy-0.2.0.tgz`.

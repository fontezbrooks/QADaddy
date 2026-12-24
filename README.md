# qadaddy

Runs recorded API calls as tests, in a terminal and on every push. It can also repeat the recorded clicks in a real browser.

You give it a recording of what a page asked its API: sign in, create a room, add a clock to the room. `qadaddy` turns that into a Playwright API test and runs it. Ids and tokens from earlier answers go into the later requests, so each run creates new records instead of reusing the recorded ones. Each step checks the status, and that the answer still has the recorded fields with the same types.

With `--refusals` it also checks that the API **refuses** what it must refuse: calls without sign-in, without the CSRF token, and from another user who asks for your records.

With `--twice` it sends the calls two times, and names the steps that work only once.

With `--browser` it opens a browser, repeats the clicks and the typing of the recording, and checks the API calls behind them. With `--browser --visual` it also compares pictures of the pages with those of the first run, and with `--browser --accessibility` it looks for accessibility problems on them.

## Install

```sh
npm install -D qadaddy @playwright/test
```

Needs Node 22 or newer and `@playwright/test` 1.50 or newer. In a new folder, run `npm init -y` first. `--refusals` and `--browser` need `qadaddy` 0.2.0 or newer. `--twice`, `--visual`, `--accessibility`, `qadaddy ci`, the formats `k6`, `mocks`, `openapi` and `postman`, and the file for an AI tool need 0.3.0 or newer. `qadaddy sign-in` needs 0.4.0 or newer. `npm install -D qadaddy@latest` updates an older one, and the [list of changes](https://github.com/fontezbrooks/QADaddy/blob/main/CHANGELOG.md) says what to do after that. Only `--browser` needs a browser:

```sh
npx playwright install chromium
```

## Recordings

A recording is a HAR file, the usual format for recorded browser traffic. Put yours into a folder such as `recordings/`. There are two ways to get one:

- **Save** in the QADaddy panel for Chrome DevTools. It keeps the passwords, cookies and tokens that were sent, so the tests run with them. The panel is not on npm: [build it from the repository](https://github.com/fontezbrooks/QADaddy#install).
- The export of Chrome's Network tab. It has no clicks in it, so it gives no browser test. Every `fetch` and XHR call in it is replayed, and a sign-in form that reloads the page, also those to other addresses. `qadaddy` does not take secrets out of such a file, and its tests use them, so do not commit it as it is.

## Commands

Run recordings. Each file is one test:

```sh
npx qadaddy run recordings/*.har.json
```

- **Variables:** each secret is a variable, such as `QADADDY_PASSWORD`, whose default is the value in the recording, as in the panel. One that you set wins, for another account or a password that changed. A file that an older version saved with its secrets taken out has no value to give: then the command names each variable that is not set and ends with code 2 before it starts a test, with or without `--browser` and `--refusals`. All files of one command read the same variables.
- **A sign-in that no recording can replay** (a one-time code, a passkey, a sign-in through another site, or a recording that starts after the sign-in): run `npx qadaddy sign-in recordings/rooms.har.json` once. It opens a browser at the first page of the recording. Sign in there in any way, and close the window. The session is saved in `.qadaddy/session.json`, and `run` sends its cookies as `QADADDY_COOKIE` where it would send the recorded cookie. The Playwright test and the clicks test of such a recording load the file as `storageState`. A `QADADDY_COOKIE` that you set wins, and a recording that signs in by itself still signs in on each run. [More](https://github.com/fontezbrooks/QADaddy/blob/main/docs/command-line.md#sign-in-once).
- **A refused sign-in:** when the site answers the call that signs in with 401 or 403, the test fails there and says why, with no value: `The sign-in (step 1) was refused with 401. The recorded password may have changed: set QADADDY_PASSWORD, or record again.`
- **The names begin with `QADADDY_`,** so that a test never sends something else your computer has set, such as a `GITHUB_TOKEN`. Scripts and tests you already have keep working as they are, with the old names without `QADADDY_`. A script you make new, a `qadaddy run` and the secrets of a workflow need the new names: put `QADADDY_` in front of each name you set today, but not of `BASE_URL`.
- **Another address:** set `BASE_URL`, for example `BASE_URL='https://staging.example.com'`, without a slash at the end. Use a test system, because each run creates real records.
- **Records that delete themselves:** to leave nothing behind, also delete the records while you record, mark those `DELETE` calls in the panel with "use as clean-up", and save. A run then sends them after the last step, also when a step failed, and only for records that the same run made. One that fails is named with its path and makes the run fail. A delete by `POST` or GraphQL cannot be marked.
- **Time:** a recording with more than 30 calls gets a longer time limit by itself, 30 seconds and 2 more for each call. A longer limit of your own, `-- --timeout=600000` for example, stays.
- **A certificate that Node does not trust:** on a work computer the company often looks into web traffic and signs it with a certificate of its own. The browser trusts that one and Node does not, so every run fails at its first call. The command then says so. Set `NODE_USE_SYSTEM_CA=1` (Node 22.19, 24.6 or newer): Node then trusts what the computer trusts. Node 22.15 to 22.18 and 23.8 or newer take `NODE_OPTIONS=--use-system-ca`. With every version, `NODE_EXTRA_CA_CERTS=company.pem` trusts the certificate in that file. Leave the check of certificates on: without it a run sends your password to whoever answers.
- **Options for Playwright** go after `--`, for example `npx qadaddy run recordings/*.har.json -- --reporter=junit`.
- **Exit code:** 0 when all tests pass, 1 when one fails, 2 when the command itself is wrong. Then nothing is started.

When a test fails, the command writes one file for each recording that failed, and prints its path:

```text
qadaddy: recordings/rooms.har.json failed. For the AI tool that you use, .qadaddy/rooms.failure.md holds what is known about it. It shows no values, only names of fields, parts of addresses and kinds. Read it before you pass it on.
```

- **What to do with it:** give it to the AI tool you use, such as Claude Code, best in the folder with the code of the API, and ask for the cause: `Read .qadaddy/rooms.failure.md and do what it says under "Your task".` The file asks it to say first whether the API changed on purpose, the API is broken or the recording is out of date, and not to weaken a check. `qadaddy` itself calls no AI and sends the file nowhere.
- **What is in it:** the step that failed, the fields of the recorded request, of the recorded answer and of the answer of now, the fields that differ, where the step got its values from, the steps before it, the code of the step and the command that runs it again.
- **It shows no values.** Where a value stood, the file says what kind it is, such as `uuid` or `text, 42 characters`. So the AI tool does not see the error message of the site. It looks into the code of the API, or asks you: the message is in the output of the run. Names made of ordinary words stay, such as `roomId` and `/api/rooms`, so read the file before you give it to anyone.
- **The next run removes it.** It is in `.qadaddy/`, which git ignores. A run that passes writes none, and neither do `--browser`, `--refusals` and `--twice`.

Check that a recording can run again and again:

```sh
npx qadaddy run --twice recordings/*.har.json
```

- **What it does:** it runs the API tests, and when that run has ended it runs them once more. The second run starts anew: no cookie, id or token of the first one is in it.
- **Use a test system only.** Both runs create real records, so you get each of them twice. Calls that are marked with "use as clean-up" delete them again, after each of the two runs.
- **A step that works once** passed the first time and failed the second. It is named with what came back: `Step 7, POST /api/invites/*/accept, works once: the second run got 409`. Usually it sends a fixed id or a name that must be new, or it uses something that can be used only once. That is the usual cause, and the command does not know it for sure.
- **A name that must be unique** is repaired with a tick: open the recording in the panel, tick the name under **Typed values** and save it again. Each run then sends the name with a new ending.
- **Another failure in the second run** is not called that: no answer, the time limit, a certificate, 408, 429 and 5xx. The command says what happened.
- **After a failed step** the test stops, so the steps after it are not tried a second time. Repair that step and run the check again: there can be one more.
- **A recording that fails already the first time** is not run again, and the command says so. A call that works only once can have had its one time while you recorded it. Set the test system back to before the recording, then run the check.
- **Several files:** all of them run once, and then those that passed run again. A step can then also fail because another file has changed something. Check that file alone to be sure.
- **Options after `--`** go to both runs. `--repeat-each` is left out, `--shard` is used for the first run only, and the HTML report does not open by itself. A report in a file, from `--reporter=html` for example, is the one of the last run.
- **Exit code:** 0 only when every recording that ran passed both times. One that `--shard` or `--grep` leaves out does not count. 1 when a step works once or a run fails.
- It is for the API tests: `--twice` cannot be used with `--browser` or `--refusals`.

Random failures are something else. Use Playwright's retries for those: `-- --retries=2`.

Check that the API refuses what it must refuse:

```sh
QADADDY_EMAIL_2='...' QADADDY_PASSWORD_2='...' npx qadaddy run --refusals recordings/*.har.json
```

- **What it sends:** the recorded calls, and next to them calls that should be refused. Without sign-in: no cookie, no token, no key. Without the CSRF token: signed in, but a write without its token. As another user: a second account signs in, makes its own records, and then asks for those of the first.
- **Use a test system only, with accounts made for testing.** A call that should be refused and is not does its work: it can change or delete something. Writes that name no record, such as one that saves a setting, are left out. A setting that has an id of its own can still be changed: in a recording it looks like a new record. Each run also creates real records, under both accounts, and the mark "use as clean-up" does not count here.
- **A failure names the call,** for example `Step 13, POST /api/rooms/*/assets, was NOT refused as another user`, with what it means and what to do when the call is meant to be open. One run names every such call.
- **The second account** is optional. Without `QADADDY_EMAIL_2` and `QADADDY_PASSWORD_2` the other tests run, and the command and the report say what was not tested. The two accounts must not share anything, such as a team.
- **What counts as refused:** 401 or 403 without sign-in, also a redirect to a sign-in page. 403 or 419 without the token. 403 or 404 as another user. Other statuses, and calls that are meant to be open, are set in the QADaddy panel and saved with the recording. 400, 422, 429 and 5xx never count.
- **The recording** has to begin at the sign-in page, and to make the records that it uses. When it holds no sign-in, the command says so: QADaddy then cannot tell for sure which calls were sent signed in. A file with nothing to test ends the command with code 2 and the reason.
- **What is tested:** the command says how many of the recorded calls are tested, how many are exactly the same as a tested one, and how many are left out. The numbers add up. The reasons are at the top of the test in `.qadaddy/`.
- **The HTML report** (`--reporter=html`) holds the headers of a call that got no answer, cookies and tokens too. Do not share it.

Repeat the recorded clicks in a browser:

```sh
npx qadaddy run --browser recordings/*.har.json
```

- **The recording** needs clicks in it: tick **Record clicks** in the QADaddy panel and begin at the sign-in page. A file without clicks ends the command with code 2.
- **The password:** the test types the recorded one into the sign-in page. A `QADADDY_PASSWORD` that you set wins. A file that an older version saved with its secrets taken out has none, so the command names it and ends with code 2 before it starts a browser.
- **Another database:** a record that was there before the recording has a variable at the top of the test, such as `QADADDY_ROOM_ID`. Without it the test looks for the recorded record. `npx qadaddy generate <file> --format browser` shows the names. All files of one command read the same variables, so run two files that both have a `QADADDY_ROOM_ID` one after the other.
- **With a window:** `npx qadaddy run --browser recordings/rooms.har.json -- --headed`.
- **How the pages look:** `npx qadaddy run --browser --visual recordings/rooms.har.json` takes a picture at the end of each page. The first run puts the pictures into `recordings/rooms.har.json-pictures/` and ends with 1. Look at each one, then commit the folder. Later runs compare, and end with 1 when a page looks different. When the new look is right, add `-- --update-snapshots` once. **Personal data can be in a picture.** Passwords, ids and the values of the `QADADDY_` variables are covered. Make the pictures on the system that runs the tests: Linux draws a page differently than a Mac.
- **Accessibility:** `npx qadaddy run --browser --accessibility recordings/rooms.har.json` looks for accessibility problems on each page with axe, and ends with 1 when it finds a new one. Install axe first: `npm install -D @axe-core/playwright`. Add `--accept-problems` once to write down the problems that have to wait. They go into `recordings/rooms.har.json-accessibility.json`, without any text of the page: commit it. axe finds only a part of the problems, so **a green run does not mean that the site is accessible**.

`run` writes the tests into `.qadaddy/`, which git ignores. It does not use your own `playwright.config.ts`.

Print a script, and run nothing:

```sh
npx qadaddy generate recordings/rooms.har.json > rooms.spec.ts
npx qadaddy generate recordings/rooms.har.json --format bash > rooms.sh
npx qadaddy generate recordings/rooms.har.json --format browser > clicks.spec.ts
npx qadaddy generate recordings/rooms.har.json --format refusals > refusals.spec.ts
npx qadaddy generate recordings/rooms.har.json --format k6 > load.ts
npx qadaddy generate recordings/rooms.har.json --format mocks > rooms.mocks.har
npx qadaddy generate recordings/*.har.json --format openapi > rooms.openapi.json
npx qadaddy generate recordings/rooms.har.json --format postman > rooms.postman_collection.json
```

The formats are `playwright` (the default), `typescript`, `bash`, `browser`, `refusals`, `k6`, `mocks`, `openapi` and `postman`.

`k6` is a load test: many users repeat the recorded chain at the same time, each with records of its own. Start it with [k6](https://grafana.com/docs/k6/latest/set-up/install-k6/) 2.0 or newer, which is not part of `qadaddy`:

```sh
QADADDY_LOAD_USERS=50 QADADDY_LOAD_TIME=2m k6 run load.ts
```

Without the first two variables it is 5 users for 30 seconds. The test fails when fewer than 99% of the calls are faster than 3 seconds, or when more than 1% of the checks fail. **Use a test system only**: it makes many real records. `DELETE` calls that are marked with "use as clean-up" delete them after each round, but not after Ctrl-C. For a site on another computer, name its host in `QADADDY_LOAD_HOST`, or nothing is sent.

`mocks` is a file of the recorded answers, for a page test that you write yourself. Playwright answers the calls of the page from it, so the test runs without the API:

```ts
await page.routeFromHAR("rooms.mocks.har", {
  url: "**/api/**",
  notFound: "abort",
});
```

With `"abort"` a call that is not in the file fails, and does not go to the real API. The answers are as old as the recording, and a `POST` is answered only when its body is exactly the same. Secrets that were found are never in the file. Names, email addresses and all else that the API answered are. A call that cannot be answered is named on stderr. [The whole test, and the limits](https://github.com/fontezbrooks/QADaddy/blob/main/docs/outputs.md#as-mocks-for-a-page-test).

`postman` is a collection that Postman and Bruno import. Like the scripts, its variables hold the recorded password, cookie and tokens, so it runs with `npx newman run` and no other file; do not share it. A variable that you set wins over each, and a refused sign-in stops the run and says so. [How to run it](https://github.com/fontezbrooks/QADaddy/blob/main/docs/outputs.md#as-a-collection-for-postman-and-bruno).

## On every push

Let the command write the workflow for GitHub Actions, in the repository that holds the recordings:

```sh
npx qadaddy ci recordings/*.har.json
```

It writes `.github/workflows/qadaddy.yml` and prints what to set on GitHub, under **Settings**, **Secrets and variables**, **Actions**: the addresses as variables. A recording that holds its password, cookies and tokens runs with them, so a secret is optional there: one that is set wins over the recorded value. A recording that an older version saved with its secrets taken out needs each of them as a secret. Set them first, then commit the workflow, `package.json`, `package-lock.json` and the recordings. The command sends nothing and changes nothing on GitHub, and it never writes over a file: to write the workflow anew, move the old one away.

> [!WARNING]
> A committed recording shows its password, cookies and tokens to whoever can read the repository: in a public repository, to everyone. Commit only a recording of a test account on a test system.

- **When it runs:** on each push, once a day, and by hand with **Run workflow**. The time of day is a line in the file, in UTC. The daily run and the button work only when the file is on the default branch. In a public repository GitHub stops the daily run after 60 days without activity.
- **Use a test system that GitHub can reach.** Each run creates real records, also the daily one. The command says how many stay behind, as far as the recording shows it. Calls that are marked with "use as clean-up" delete them in the API test, not in the browser test.
- **Two jobs:** the API test, and the browser test when a recording has clicks in it. When a value that a test needs is not set, a job names it and sends nothing. A secret that is not set on GitHub but held in the recording is left out, so the test takes the recorded value.
- **A failure** is named in the summary of the run. The results are also kept for 7 days as a JUnit file. It holds what the run prints, so also what the server answered to a refused call. Everyone who can read the repository can download it: when the repository is public, everyone who is signed in to GitHub.
- **The HTML report is not uploaded,** because it can hold cookies and tokens. To have it all the same, in a private repository, write `--reporter=list,github,junit,html`, copy the last step of the job, and change two lines in the copy: `name: report` and `path: playwright-report/`.
- **Not in it:** `--refusals`, `--twice` and the load test, because they send calls that should be refused, or many more calls. For `--twice`, put it behind `npx qadaddy run` in the job `api`. For `--refusals`, copy that job, change `api` in its first line to `refusals` and `api-test` to `refusals-test` in all three places, put `--refusals` behind `npx qadaddy run`, and add `QADADDY_EMAIL_2` and `QADADDY_PASSWORD_2` under `env:`, written like the other secrets. Start the load test by hand.
- **Workflows you copied from an older version of this page** run the same tests a second time. Remove them.

## What stays in a saved recording

The QADaddy panel saves a recording with its secrets: the passwords that were sent, cookies and tokens, so that a script made from it later still runs with the recorded session. The panel says so in red. Do not share such a file or commit it, and record with a test account. Only the value of a password field on the page is never read.

The scripts and tests that `qadaddy run` and `qadaddy generate` make from such a file hold them too, as those of the panel do; the browser test types the recorded password. A file that an older version saved with its secrets taken out still opens, and the scripts made from it ask for each secret. So does the collection for Postman and Bruno. The mocks and the OpenAPI draft leave the secrets that QADaddy finds out:

- **Taken out:** passwords, cookies and tokens. Each is replaced by a stand-in, or left out.
- **Still there:** names, email addresses, ids, texts you typed, and everything else the API answered.
- **Secrets that can be missed:**
  - one under a name that does not say so, such as `pin` or `code` in something you typed
  - one in the path of a URL
  - one that the site sends back in another encoding, such as base64
  - one in the text of a file you uploaded
  - one in a header such as `X-Session-Id` or `X-Signature`, in a file saved by version 0.2.0 or an older one. Opening that file and saving it again does not take it out: record again, or take the value out by hand

Look through a file before you commit or share it.

## Security

Report a security problem in private, not in a public issue. The [security policy](https://github.com/fontezbrooks/QADaddy/security/policy) says how.

## Licence

MIT

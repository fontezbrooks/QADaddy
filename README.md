# qadaddy

Runs recorded API calls as tests, in a terminal and on every push, without a browser.

You give it a recording of what a page asked its API: sign in, create a room, add a clock to the room. `qadaddy` turns that into a Playwright API test and runs it. Ids and tokens from earlier answers go into the later requests, so each run creates new records instead of reusing the recorded ones. Each step checks the status, and that the answer still has the recorded fields with the same types.

It tests API calls only. It does not click, and it does not test the page itself. The QADaddy panel can write a browser test that repeats your clicks, but this tool has no format for it yet.

## Install

```sh
npm install -D qadaddy @playwright/test
```

Needs Node 22 or newer and `@playwright/test` 1.50 or newer. You do not have to install a browser. In a new folder, run `npm init -y` first.

## Recordings

A recording is a HAR file, the usual format for recorded browser traffic. Put yours into a folder such as `recordings/`. There are two ways to get one:

- **Save** in the QADaddy panel for Chrome DevTools. It takes the secrets out of the file. The panel is not on npm.
- The export of Chrome's Network tab. Every `fetch` and XHR call in it is replayed, also those to other addresses. `qadaddy` does not take secrets out of such a file, so do not commit it as it is.

## Commands

Run recordings. Each file is one test:

```sh
PASSWORD='...' npx qadaddy run recordings/*.har.json
```

- **Variables:** a secret is read from the environment, not from the recording. When one is missing, the test names it. All files of one command read the same variables.
- **Another address:** set `BASE_URL`, for example `BASE_URL='https://staging.example.com'`, without a slash at the end. Use a test system, because each run creates real records.
- **Options for Playwright** go after `--`, for example `npx qadaddy run recordings/*.har.json -- --reporter=junit`.
- **Exit code:** 0 when all tests pass, 1 when one fails, 2 when the command itself is wrong. Then nothing is started.

`run` writes the tests into `.qadaddy/`, which git ignores. It does not use your own `playwright.config.ts`.

Print a script, and run nothing:

```sh
npx qadaddy generate recordings/rooms.har.json > rooms.spec.ts
npx qadaddy generate recordings/rooms.har.json --format bash > rooms.sh
```

The formats are `playwright` (the default), `typescript` and `bash`.

## On every push

Commit `package.json`, `package-lock.json` and the recordings. For GitHub Actions, save this as `.github/workflows/api-tests.yml`:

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
          PASSWORD: ${{ secrets.PASSWORD }}
```

Set both values in the repository under **Settings**, **Secrets and variables**, **Actions**. `BASE_URL` has to be an address that GitHub can reach.

## What stays in a saved recording

This is about files saved by the QADaddy panel with **Redact secrets** on, which is the default.

- **Taken out:** passwords, cookies and tokens. Each is replaced by a stand-in such as `qadaddy-redacted-3`.
- **Still there:** names, email addresses, ids, texts you typed, and everything else the API answered. So record with a test account.
- **Secrets that can be missed:**
  - one under a name that does not say so, such as `pin` or `code` in something you typed, or an `X-Session-Id` header
  - one in the path of a URL
  - one that the site sends back in another encoding, such as base64
  - one in the text of a file you uploaded

Look through a file before you commit or share it.

## Licence

MIT

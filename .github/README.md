<h1 align="center">
  <img src="../docs/banner.svg" alt="QADaddy" width="560">
</h1>

<h4 align="center">A Chrome DevTools panel that records a page's API calls and clicks, and a command line tool that runs them as tests.</h4>

<p align="center">
  <img src="https://img.shields.io/badge/licence-MIT-blue?style=flat-square" alt="Licence: MIT">
  <img src="https://img.shields.io/badge/runs%20on-Chrome%20110%2B-555?style=flat-square" alt="Runs on Chrome 110 or newer">
  <img src="https://img.shields.io/badge/needs-Node%2022.18%2B-555?style=flat-square" alt="Needs Node 22.18 or newer">
</p>

<p align="center">
  <a href="#status">Status</a>&nbsp;•
  <a href="#install">Install</a>&nbsp;•
  <a href="#updating">Updating</a>&nbsp;•
  <a href="#use">Use</a>&nbsp;•
  <a href="#features">Features</a>&nbsp;•
  <a href="#limits">Limits</a>&nbsp;•
  <a href="#how-it-is-built">How it is built</a>&nbsp;•
  <a href="#tests">Tests</a>&nbsp;•
  <a href="#linting-and-formatting">Linting</a>&nbsp;•
  <a href="#docs">Docs</a>&nbsp;•
  <a href="#licence">Licence</a>
</p>

---

<table><tr><td>

**QADaddy** writes a script that replays the whole chain of calls. The script takes ids from earlier responses and passes them to later requests, so a second run creates new records instead of reusing the recorded ones. You get TypeScript (`fetch`), bash (`curl` and `jq`), a Playwright API test, a Playwright browser test that repeats your clicks, a Playwright test of what the API must refuse, or a load test for k6.

<img src="../docs/panel.png" width="100%" alt="The demo site on the left and the QADaddy panel on the right, while it records. Record clicks is ticked. The panel lists the opened pages, clicks and typed values with the 18 requests they made, starting with the sign-in, two of them left out of the script. Below are two detected links (the CSRF token header of each write), the choice between TypeScript, bash, Playwright test, Browser test and Refusal test, and the start of the generated TypeScript script">
<p align="right"><sub>A recording made on the demo site. Another one, with <a href="../docs/example.md">the script it gives</a>, is in the docs.</sub></p>

</td></tr></table>

## Status

**Working.** You build the panel from this repo. The command line tool is on npm.

QADaddy is meant to become an all in one QA tool. Today it does one part of that: it records the API calls of a page and your clicks behind them, and tests the API with them. A browser test can repeat the clicks, and compare pictures of the pages.

- **On npm:** [`qadaddy`](https://www.npmjs.com/package/qadaddy), the command line tool. The browser test and the refusal test need version 0.2.0 or newer. The load test, the mocks, the OpenAPI draft, the collection for Postman and Bruno, the visual and accessibility checks, the second-run check and `qadaddy ci` need 0.3.0 or newer. `qadaddy sign-in` needs 0.4.0 or newer.
- **After an update:** the [list of changes](../CHANGELOG.md) says what is new and what to do.
- **Really tried:** on 18 December 2026 the scripts and tests that it writes ran against the demo site, on a Mac.

## Install

Needs Chrome 110 or newer, and Node 22.18 or newer to build it. The extension asks for no permissions.

1. Get the code:

   ```sh
   git clone https://github.com/fontezbrooks/QADaddy.git
   cd QADaddy
   ```

2. Build it, in the root of this repo. This makes the folder `dist/extension/`:

   ```sh
   npm ci && npm run build
   ```

3. Open `chrome://extensions`.
4. Turn on **Developer mode** (top right).
5. Click **Load unpacked** and choose the `dist/extension/` folder of this repo.

> [!NOTE]
> If DevTools is already open on a tab, close and reopen it. The panel is added when DevTools opens.

## Updating

Chrome loads what was built, so build again after each pull. A git hook can do that for you. Turn it on once:

```sh
git config core.hooksPath .githooks
```

From then on each `git pull` builds the panel, and first runs `npm ci` when `package-lock.json` changed. When a build fails, the hook says so and the panel of the build before stays. Without the hook, run `npm run build` yourself. Then close and reopen DevTools.

## Use

Record, copy, run, on the demo site in `demo/`. The bash script needs `curl` and `jq`.

1. Set up the demo site, once:

   ```sh
   cd demo
   npm install
   cp .env.example .env.local
   ```

   Set `BETTER_AUTH_SECRET` in `.env.local` to a random value (`openssl rand -base64 32` prints one).

2. Start it with `npm run dev` and open http://localhost:3000. You get the sign-in page. Do not sign in yet.
3. Open DevTools (F12, or Cmd+Option+I on a Mac) and choose the **QADaddy** tab. It may be behind the `»` menu.
4. Click **Start recording**. Recording has to start on the sign-in page, so that the sign-in is the first call of the chain.
5. In the page: sign in as `demo@example.com` with the password `demo-password`, add a clock, add a room, then add the clock to the room.
6. Click **Stop recording**, choose **TypeScript**, **bash**, **Playwright test**, **Browser test**, **Refusal test** or **Load test (k6)**, and click **Copy**.
7. Save the script under the name that the panel shows above it, and run it with the command next to that name. For the two scripts that is:

   ```sh
   bash chain.sh
   node chain.mts
   ```

Run it again and you get a second clock and a second room with new ids. How to run each of the six, and what can go wrong: [docs/outputs.md](../docs/outputs.md).

### From the command line

Click **Save** in the panel, and put the file into a folder `recordings/` of the project that will hold the tests. Then, in that project:

```sh
npm install -D qadaddy @playwright/test
npx qadaddy run recordings/*.har.json
```

Each recording is one test. Scripts you already have keep working as they are, with names without `QADADDY_`. What you make new needs [the new ones](../docs/command-line.md). Another address, a run on every push, and the install without npm: [docs/command-line.md](../docs/command-line.md).

## Features

| Feature | What it does |
| --- | --- |
| **[Scripts](../docs/outputs.md#as-a-script-typescript-or-bash)** | Replay the chain with plain `node`, or with `bash`, `curl` and `jq`. |
| **[Playwright test](../docs/outputs.md#as-a-playwright-test)** | Sends the same chain without a browser, and checks the status and the fields of each answer. |
| **[Browser test](../docs/outputs.md#as-a-browser-test)** | Opens a real browser, repeats your clicks and typing, and checks the calls behind them. |
| **[Visual checks](../docs/command-line.md#how-the-pages-look)** | Compares a picture of each page in the browser test with the one of the first run. Ids and passwords are covered. |
| **[Accessibility checks](../docs/command-line.md#accessibility-problems)** | Looks for accessibility problems on each page of the browser test, and fails on new ones. It finds only a part of them: a green run does not mean that the site is accessible. |
| **[Refusal test](../docs/outputs.md#as-a-refusal-test)** | Checks that the API refuses calls without sign-in, without the CSRF token, and from another user. |
| **[Mocks](../docs/outputs.md#as-mocks-for-a-page-test)** | Saves the recorded answers without the secrets it finds, so that a Playwright test of a page runs without the API. |
| **[OpenAPI draft](../docs/outputs.md#as-a-draft-of-an-openapi-file)** | Writes a first description of the API from one or more recordings, without any recorded value, and with links for the ids that go from one call into the next. |
| **[Postman and Bruno](../docs/outputs.md#as-a-collection-for-postman-and-bruno)** | Writes the chain as one collection that both tools import. Each id goes from its answer into the next request, and each secret it finds is an empty variable. |
| **[Second-run check](../docs/command-line.md)** | Runs a recording twice on the command line, and names the steps that work only once. |
| **[Unique test data](../extension/README.md#unique-test-data)** | Puts an ending that is new in each run behind the names you tick, so that the second run is not refused. |
| **[Clean-up after a run](../extension/README.md#clean-up-after-a-run)** | Sends the `DELETE` calls that you mark after the last step, also when a step failed, and only for records that the run made. |
| **[Recorded clicks](../docs/outputs.md#see-which-click-made-which-call)** | Shows which click made which call. |
| **[Saved recordings](../docs/outputs.md#save-it-for-later)** | Saves a recording as a HAR file without the secrets it finds, and opens it again later. |
| **[Your own site](../docs/outputs.md#on-your-own-site)** | Keeps the calls to the addresses you choose, also when the API is on another one than the page. |
| **[Command line](../docs/command-line.md)** | Runs saved recordings as tests in a terminal, or prints their scripts. |
| **[On every push](../docs/command-line.md#on-every-push)** | Writes the workflow that runs the recordings with GitHub Actions, and names what to set there. |
| **[Ids and tokens](../docs/what-it-handles.md)** | Takes them from earlier answers of the same run, and puts them into the address, the query, the body or a header. |
| **[Sign-in](../docs/what-it-handles.md)** | Signs in by itself when the sign-in was recorded, and keeps the cookies. |
| **[Secrets](../docs/what-it-handles.md)** | Makes each password, token and key that it finds by name a variable, with the recorded value as its default. One that you set wins. |

## Limits

> [!WARNING]
> **Use the refusal test on a test system only, with two accounts made for testing that share nothing.** A call that should be refused and is not does its work.

- **A replay creates real data.** Point `BASE_URL` at a sandbox. [Use as clean-up](../extension/README.md#clean-up-after-a-run) deletes it again.
- **Secrets are found by the name of the field, not by its value.** A secret under a plain name (`key`, `pin`), in a URL path or inside an uploaded file is not redacted. Check the script before sharing it.
- **No file uploads.** A multipart body is replayed as text, which breaks a binary file.
- **The browser test can press in the wrong row** when the row holds no id that an answer returned. It was tried in Chromium only.
- **It signs in only when the sign-in was recorded.** Otherwise the script reads a live session cookie from `QADADDY_COOKIE`. Or sign in once with [`qadaddy sign-in`](../docs/command-line.md#sign-in-once): it saves the session in `.qadaddy/session.json`, `qadaddy run` sends its cookies as `QADADDY_COOKIE`, and the Playwright test and the clicks test of `run` load it. The session runs out, and `generate` and `ci` do not use it.

All the limits: [docs/limits.md](../docs/limits.md).

## How it is built

TypeScript, built with `tsc` alone. The panel and the command line tool have no dependencies; `qadaddy run` uses the Playwright of your project. The demo site is Next.js with SQLite.

- **One engine.** The panel and the command line tool use the same code, `extension/lib/`.
- **What it writes stands alone.** A script or a test imports nothing of QADaddy, so it runs where QADaddy is not installed.
- **Only values that look like ids are linked,** and only when an earlier response returned exactly that value. So common words never link by chance.
- **A password field is never read,** with **Redact secrets** on or off.

### Folders

- `extension/`: the Chrome extension. `lib/` holds the pure logic (filtering, link detection, script writing); `panel.ts` is the only code that calls `chrome.*`. Its tests are in `extension/test/`.
- `cli/`: the command line tool, which uses `extension/lib/` too. `package.json` in the root is there to build, test and pack it.
- `dist/`: what `npm run build` makes from these two: `dist/extension/` for Chrome and `dist/cli/` for the command line. It is not in git, so do not change files there.
- `test/`: the tests of the repo itself: its rules, the build and the git hooks.
- `.githooks/`: the hook that [builds after a pull](#updating), and the one that [checks a commit](#linting-and-formatting).
- `README.md` in the root: the page of the tool on npm. npm always takes the one in the root. This README is in `.github/`, where GitHub looks first.
- `demo/`: the Next.js demo site. It has its own dependencies and its own tests in `demo/tests/`.
- `docs/`: the long parts of this README, its banner and the screenshots.

## Tests

Needs Node 22.18 or newer, and `npm ci` once for TypeScript. From the repo root, this checks the types, builds `dist/` and runs the tests of the extension and of the command line tool:

```sh
npm test
```

It fails when a test fails, and also when the tests cover less than 99% of the lines, 98% of the branches or 99% of the functions. To run one file, build first, because the tests of the tool start `dist/cli/qadaddy.js`:

```sh
npm run build && node --test cli/test/cli.test.ts
```

All code is TypeScript. A JavaScript file fails the tests (`test/repo.test.ts`).

Some tests pack the tool with `npm pack`, install it in a temporary folder without the network, and check what is in the package. The tests that run a generated script need `bash`, `curl` and `jq`, and are skipped without them. One set starts the TypeScript script with the lowest Node version it names: it looks for Node 22.18.0 where nvm installs it (`nvm install 22.18.0`), or at `LOWEST_NODE_BIN`, and is skipped when it is not there.

GitHub runs the same tests on each pull request and on each push to `main`, on Node 22.18.0 and on Node 26 (`.github/workflows/test.yml`). The set for the lowest Node version runs in the first of the two. The Node 26 job also installs `demo/` and checks the types of its tests (`cd demo && npx tsc -p tests`).

The tests for `demo/` need an install of their own, next to the one in the root, and are run separately. They build `dist/` first. They include the end-to-end check: the scripts and the Playwright tests generated from a recording of the demo run against the built site.

```sh
npm ci && cd demo && npm install && npm test
```

## Linting and formatting

[Ultracite](https://www.ultracite.ai) sets the rules, with Oxlint and Oxfmt. Needs Node 22.22.2, 24.15 or newer, and `npm ci` once.

```sh
npm run fix
npm run check
```

`fix` formats the files and repairs what it can. `check` only says what is wrong. Both take file names: `npm run check -- cli/qadaddy.ts`.

Two hooks do this for you:

- **When Claude Code edits a file,** `.claude/settings.json` fixes that file at once, and tells Claude what is left to do by hand.
- **When you commit,** `.githooks/pre-commit` fixes the staged files and commits the fixed ones. When something is left that it cannot fix, it prints that and there is no commit. The hook is on when `core.hooksPath` is set, see [Updating](#updating).

In VS Code, `.vscode/settings.json` formats a file with the same rules when you save it, which needs the Oxc extension (`oxc.oxc-vscode`).

In an emergency, `git commit --no-verify` commits without the hook. GitHub still finds it: the check runs on each pull request too, in the Node 26 job.

Look at what a fix did before you commit it. Some fixes change what the code does: `innerText` becomes `textContent`, for example, which holds hidden text too.

Recordings, recorded hashes and other files that must stay byte for byte are left alone. `oxfmt.config.ts` lists them, each with its reason. The rules are in `oxlint.config.ts`, with the few exceptions and their reasons, and those for the demo site in `demo/oxlint.config.ts`.

## Docs

- [An example](../docs/example.md): the script that a recording gives, and the demo site it was made on.
- [What QADaddy writes](../docs/outputs.md): the scripts and the three tests, recorded clicks, saved recordings, and your own site.
- [The command line](../docs/command-line.md): how to use `qadaddy`, the workflow for GitHub Actions, and the install without npm.
- [What it handles](../docs/what-it-handles.md): ids, tokens, sign-in, GraphQL, service workers and more than one address.
- [What it doesn't handle yet](../docs/limits.md): all the limits.
- [Changes](../CHANGELOG.md): what each version brought, and what to do after an update.
- [Publishing](../docs/publishing.md): how a version gets on npm.
- [The extension](../extension/README.md): the full reference, with every panel control, what the script contains, and the rules for finding links.
- [The demo site](../demo/README.md): its settings, the API tables and its tests.
- [Security](../SECURITY.md): how to report a vulnerability in private, and the rules that every change keeps.

## Licence

[MIT](../LICENSE). Some files for AI agents contain text of other projects: [THIRD-PARTY-NOTICES.md](../THIRD-PARTY-NOTICES.md).

Part of [appDaddy Studios](https://www.appdaddystudios.com)

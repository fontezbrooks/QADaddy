# Run recordings from the command line

`qadaddy` is a small command line tool in this repo. It turns saved recordings into scripts and runs them, without the panel: as API tests, or as clicks in a browser. It needs Node 22 or newer. It is [on npm](https://www.npmjs.com/package/qadaddy).

> [!IMPORTANT]
> `--browser`, `--refusals` and the formats `browser` and `refusals` need version 0.2.0 or newer. `--twice`, `--visual`, `--accessibility`, the formats `k6`, `mocks`, `openapi` and `postman`, `qadaddy ci` and the file for an AI tool need 0.3.0 or newer. `qadaddy sign-in` needs 0.4.0 or newer. `npm ls qadaddy` shows the version you have, and `npm install -D qadaddy@latest` gets the newest one. The [list of changes](../CHANGELOG.md) says what to do after an update.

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
   npx qadaddy run recordings/*.har.json
   ```

Each recording is one test. The command ends with Playwright's exit code: 0 when all pass, 1 when one fails. When the command itself is wrong, it starts nothing, says why in one line and ends with 2.

- **Another address:** set `BASE_URL`, for example `BASE_URL='https://staging.example.com'`, without a slash at the end.
- **In a browser:** `--browser` repeats the recorded [clicks](outputs.md#as-a-browser-test) instead of the calls alone. Install the browser once:

  ```sh
  npx playwright install chromium
  npx qadaddy run --browser recordings/*.har.json
  ```

  The test types the recorded password into the sign-in page, and a `QADADDY_PASSWORD` that you set wins. A file without clicks ends it with 2, and so does a missing browser. So does a file that an older version saved with its secrets taken out, when a value such as `QADADDY_PASSWORD` is not set. Then nothing is started.

- **How the pages look:** `--browser --visual` also compares [pictures of the pages](#how-the-pages-look).
- **Accessibility:** `--browser --accessibility` also looks for [accessibility problems](#accessibility-problems) on each page.

- **What must be refused:** `--refusals` runs the [refusal test](outputs.md#as-a-refusal-test). It sends calls that should be refused, so use a test system only, with accounts made for testing:

  ```sh
  QADADDY_EMAIL_2='second@example.com' QADADDY_PASSWORD_2='...' npx qadaddy run --refusals recordings/*.har.json
  ```

  Without `QADADDY_EMAIL_2` and `QADADDY_PASSWORD_2` it says what it did not test. With the same account twice it ends with 2.

- **Can it run again:** `--twice` runs the API tests, waits for the end, and runs them once more from the start. It names each step that passed the first time and failed the second. Both runs create their records, so use a test system only:

  ```sh
  npx qadaddy run --twice recordings/*.har.json
  ```

  On the demo site, a guest who accepts an invite twice gets this:

  ```text
  qadaddy: recordings/invite.har.json: Step 5, POST /api/rooms/*/invites/*/accept, works once: the second run got 409. Usually it sends a value that must be new each time, or uses something that works only once. Record it again so that an earlier step makes what it needs, or set the test system back before each run. The step after it was not tried a second time: the test stops at the first step that fails.
  ```

  When the value is a name that must be unique, a tick next to it under **Typed values** in the panel repairs the step: save the recording again, and [each run sends a new name](../extension/README.md#unique-test-data). Calls marked with **Use as clean-up** run at the end of [each of the two runs](../extension/README.md#clean-up-after-a-run).

  It ends with 0 only when every recording that ran passed both times. A second run that gets no answer, hits the time limit or gets a 408, 429 or 5xx ends with 1 too, and is not called "works once". A recording that fails already the first time is not run again: an invite that you accepted while you recorded is used up, so set the test system back first. `--twice` cannot be used with `--browser` or `--refusals`.

- **Another database:** a room that was there before the recording has a variable at the top of the browser test, such as `QADADDY_ROOM_ID`. Set it to the id of a room in that database. Without it the test looks for the recorded one.
- **Variables:** each secret of a recording is a variable, such as `QADADDY_PASSWORD`, with the recorded value as its default, as in the panel. One that you set wins. A file that an older version saved with its secrets taken out has no value to give, so its tests ask for each, the browser test too: the command names each one that is not set, or set to an empty value, and ends with 2 before it starts a test. All recordings of one command read the same ones, so two accounts need two commands, one after the other.
- **The names begin with `QADADDY_`,** so that a test never sends something else your computer has set, such as a `GITHUB_TOKEN`. Scripts and tests you already have keep working as they are, with the old names without `QADADDY_`. A script you make new, a `qadaddy run` and the secrets of a workflow need the new names: put `QADADDY_` in front of each name you set today, but not of `BASE_URL`. An older version of `qadaddy` asks for the old names, and its message says which.
- **Options for Playwright** go after `--`:

  ```sh
  npx qadaddy run recordings/*.har.json -- --reporter=junit
  ```

- **Only the script:** `generate` prints it, as a Playwright test or in another format. It is the script that the panel shows for the same file: each secret that QADaddy finds is read from the environment, with the recorded value as its default. Only a file that an older version saved with its secrets taken out gives a script that stops without them. So does the collection, whose variables hold the recorded values. The mocks, the OpenAPI draft and the browser test leave them out:

  ```sh
  npx qadaddy generate recordings/rooms.har.json > chain.spec.ts
  npx qadaddy generate recordings/rooms.har.json --format bash > chain.sh
  npx qadaddy generate recordings/rooms.har.json --format k6 > load.ts
  npx qadaddy generate recordings/rooms.har.json --format mocks > rooms.mocks.har
  npx qadaddy generate recordings/*.har.json --format openapi > rooms.openapi.json
  npx qadaddy generate recordings/rooms.har.json --format postman > rooms.postman_collection.json
  ```

  The formats are `playwright`, `typescript`, `bash`, `browser`, `refusals`, `k6`, `mocks`, `openapi` and `postman`. `k6` is a [load test](outputs.md#as-a-load-test), for a test system only. `qadaddy run` does not start it: k6 does, with `k6 run load.ts`. `mocks` is no script but a file of recorded answers, for [page tests of your own](outputs.md#as-mocks-for-a-page-test). What cannot be in it is named on stderr, and a recording in which no call can be answered ends with 2. `openapi` is a [draft of the description of the API](outputs.md#as-a-draft-of-an-openapi-file), and the only format that takes several recordings. What it leaves out, and each part of a path that is in doubt, is named on stderr. When no call can be described, it ends with 2. `postman` is a [collection for Postman and Bruno](outputs.md#as-a-collection-for-postman-and-bruno). The variables that need a value and what is not in it are named on stderr. When no call can be sent, or one needs a value that nothing gives, it ends with 2.

  For the scripts and tests, `generate` also names the call that signs in on stderr, in the words of the panel. stdout holds only the script:

  ```text
  qadaddy: recordings/rooms.har.json: Step 1 signs in: POST /api/auth/sign-in/email. Each run signs in again with the recorded user name and password.
  ```

  A recording without a sign-in, whose script sends the cookie that the browser had, gets the panel's note on that cookie there instead, which ends with `That cookie runs out: record again from the sign-in page.` The browser test keeps its cookies in the browser and gets no such note. `run` names the step that signs in with the same line, once for each recording that signs in and before the tests start, also with `--browser`, `--refusals` and `--twice`. It prints no note on the cookie: it has lines of its own about a [saved session](#sign-in-once).

`run` writes the tests into a folder `.qadaddy/` next to your `package.json`, which git ignores. The settings of your own `playwright.config.ts` are not used. Only the pictures of `--visual` and the known problems of `--accessibility` lie next to the recording. What is in the folder is in [extension/README.md](../extension/README.md#what-the-command-line-tool-writes).

## Sign in once

Some sign-ins cannot be replayed: a one-time code, a link by mail, a passkey, a sign-in through another site, or a recording that you started after you signed in. The script then sends the session cookie that the browser had, as `QADADDY_COOKIE`, and that cookie runs out. Instead of copying a new one by hand, sign in once:

```sh
npx qadaddy sign-in recordings/rooms.har.json
```

It opens the browser of Playwright, with a window, at the first page of the recording: the page of its first click, or else the first address it sends to. `BASE_URL` moves it, as it moves the calls. Sign in there in any way the site offers, then close the window. The session is saved when the window closes, in `.qadaddy/session.json`, in the `storageState` format of Playwright. The command also adds `.qadaddy/` to the `.gitignore` of the folder, unless Git already ignores `.qadaddy/session.json`: it asks `git check-ignore`, which weighs every rule, also a later `!` line and `.git/info/exclude`. Outside a Git repository, or without `git`, it adds the line once. It needs the browser of Playwright: `npx playwright install chromium`. Signing in again replaces a session that `sign-in` saved. A link in the place of `.qadaddy`, `.qadaddy/.gitignore` or `.qadaddy/session.json`, or a file there that is no saved session, ends it with 2 before the browser opens, and the line says which one, with `Remove it first.`; so does a `.gitignore` of the folder that is a link, when the command would add its line to it. It ends with 0 when the session is saved, and with 2 when it is not, for example when the browser was quit before its window was closed.

```text
qadaddy: Sign in at http://localhost:3000/sign-in in the window that opens, in any way the site offers. Then close the window: the session is saved when it closes.
qadaddy: Saved the session in .qadaddy/session.json. It can act as you, so keep it to yourself: git ignores it. qadaddy run sends it where a recording has no sign-in that it can replay.
```

From then on `qadaddy run` and `qadaddy run --refusals`, `--twice` too, send the cookies of that session for each address whose script would send the recorded cookie: those of its host that have not run out. It says so for each recording, without the value:

```text
qadaddy: recordings/rooms.har.json: QADADDY_COOKIE comes from the saved session in .qadaddy/session.json.
```

- **A `QADADDY_COOKIE` that you set wins** over the saved session. An empty one counts as not set.
- **Recordings of more than one site in one run** read the same variables. So a variable comes from the saved session only when it gives each recording that reads it the same cookies; otherwise none gets it, and the line says to run them one at a time.
- **A recording that signs in by itself** still signs in on each run, with its password, cookie or token. It gets nothing from the saved session, and `sign-in` says so.
- **When it runs out,** the run uses the recorded cookie again and says that the saved session has no cookie that has not run out. A server can also end a session early: after a failed run that sent the saved session, `run` says to sign in again when the server refused it with 401 or 403. After a failed `run --browser` whose clicks test loaded the file, it prints one line instead, which also names a page that asked to sign in:

  ```text
  qadaddy: If a page of the clicks test asked to sign in, or the server refused it with 401 or 403, the saved session of .qadaddy/session.json has run out: sign in again with qadaddy sign-in.
  ```

- **The Playwright test and the clicks test load the whole file** as Playwright's `storageState`, with its cookies and its `localStorage`, for a recording that has no sign-in they can replay: the Playwright test when it sends the recorded cookie and no step signs in, the clicks test of `run --browser` when the recording started signed in. That clicks test then does not start signed out. A request that sends its own `Cookie` header, such as the recorded cookie or `QADADDY_COOKIE`, gets no cookie of the file. The first lines of the test say that it loads the file. `generate` and `ci` never load it: their tests run where the file is not.
- **A file that is no session** that `sign-in` saved ends the run with 2 before a test starts. Remove it, then sign in again: `sign-in` does not write over it.

> [!WARNING]
> `.qadaddy/session.json` can act as you on the site until the session ends. Only you may read it, and git ignores it. Do not share it or copy it into a repository. See [limits](limits.md).

## How the pages look

With `--visual` the browser test takes a picture at the end of each page and one at the end of the test. It compares each with the picture of the first run.

1. Run it once. It makes the pictures, names them and ends with 1, because there was nothing to compare with:

   ```sh
   npx qadaddy run --browser --visual recordings/rooms.har.json
   ```

2. Look at each picture in `recordings/rooms.har.json-pictures/`. When they are right, commit the folder.
3. Run it again. It ends with 0 when all pages look the same, and with 1 when one looks different. Then it names the pictures with the old look, the new look and the difference, in `.qadaddy/results/`.
4. When the new look is right, take it over, look at the new pictures and commit them:

   ```sh
   npx qadaddy run --browser --visual recordings/rooms.har.json -- --update-snapshots
   ```

Without `--update-snapshots` no picture is ever replaced, and none is deleted. A picture that is missing fails the run, also on GitHub.

> [!WARNING]
> A picture holds what the page shows, so also names and email addresses. Record with a test account, and look at each picture before you commit it. After a failed run, `error-context.md` in `.qadaddy/results/` holds the text of the page too, and so does Playwright's HTML report (`--reporter=html`). There nothing is covered.

**What is covered.** Before each picture these become `xxxx`, and the page gets its own text back afterwards:

- password fields, and each place that shows the value of a `QADADDY_` variable
- ids and tokens: 12 signs or more with letters and digits, 20 or more with large and small letters, 6 digits or more, the first 8 signs of an id, and an id that ends with `…`
- times as a computer writes them, such as `2026-12-20T02:26:15Z`

For this, no page is given a value: it hands its texts to the test and gets them back covered. It can see which of its texts were covered.

**A frame from another site is left out** (another host or another port), such as a payment form, a chat or an advertisement, and so is a frame in a sandbox that the page cannot read. Its place in the picture is empty, so a change in it is not found. Such a frame learns nothing: no value, and not which of its texts would be covered. A frame from the site itself is compared like the rest of the page. One case is not covered: a frame from another site in a closed shadow root, when that shadow root itself lies in a frame of the site. The picture then shows what the frame shows. Hide the frame of the site with `cover.css`.

**What you cover yourself.** A clock, a picture that changes or a list that grows makes each run red. Write a file `cover.css` into the folder of the pictures. It counts only while a picture is taken:

```css
.clock,
.picture-of-the-day {
  visibility: hidden;
}
.old-rooms {
  display: none;
}
```

Then take the pictures again with `-- --update-snapshots`.

**What stays shaky:**

- **A list with the records of earlier runs** grows each time. Start with an empty test system, delete the records while you record, or hide the list.
- **Dates and times in words,** such as `3 minutes ago`, short numbers such as `#42`, and ids with fewer signs than above.
- **Ids and values that are no text of the page:** in a canvas, a QR code or an image, or in a text that CSS adds. A value that the page shows in several pieces, such as one letter at a time, is not found either.
- **A message that goes away by itself** can be in one picture and not in the next.
- **Another computer.** Linux, Windows and a Mac draw letters differently, and so does another version of the browser. The name of a picture says the page, the browser and the system, such as `02-home-end-chromium-darwin.png`, so each system has its own. With `--headed` pages can look different too.
- A second tab gets no picture, and a page that differs only behind the `?` in its address is the same page. After a new recording, pictures that no test uses any more stay in the folder. Delete them by hand.

**Pictures for GitHub** have to come from GitHub's Linux. `qadaddy ci` does not write this, so add it to the job `browser` by hand:

1. Put `--visual` behind `npx qadaddy run --browser`, and copy this step to the end of the job:

   ```yaml
   - uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2
     if: ${{ !cancelled() }}
     with:
       name: pictures
       path: |
         recordings/*-pictures/*.png
         .qadaddy/results/**/*.png
       include-hidden-files: true
       retention-days: 7
   ```

2. Push. The browser test fails, because it has no pictures for Linux yet.
3. Download **pictures** under **Artifacts** of that run. Look at each, put the folders `*-pictures` into `recordings/` and commit them.

Everyone who can read the repository can download the pictures. These steps were not tried on GitHub yet.

## Accessibility problems

With `--accessibility` the browser test looks for accessibility problems on each page, with [axe](https://github.com/dequelabs/axe-core). It looks at the end of each page and at the end of the test, where `--visual` takes its pictures. A new problem makes the run red.

> [!IMPORTANT]
> axe finds only a part of the problems: about 57% by its own count. A green run does not mean that the site is accessible. Whether a text describes its picture, or whether a person can use the page with the keyboard alone, only a person can tell.

1. Install axe next to Playwright. It needs Node 22.12 or newer, and without it the command ends with 2:

   ```sh
   npm install -D @axe-core/playwright
   ```

2. Run it. A site without problems is green the first time, and no file is written:

   ```sh
   npx qadaddy run --browser --accessibility recordings/rooms.har.json
   ```

3. A problem that is not known yet ends the run with 1. It says the rule, a link that explains it, and the place:

   ```text
   Error: New accessibility problems on the page /rooms/*:

   label: Form elements must have labels
     https://dequeuniversity.com/rules/axe/4.14/label
     main form input
       body > main > form:nth-child(2) > input
   ```

   The last line works in the DevTools of your browser: `document.querySelector('body > main > form:nth-child(2) > input')`. After `>>` comes a part inside a frame or a shadow root.

4. Repair it. When it has to wait, write it down as known, look at the file and commit it:

   ```sh
   npx qadaddy run --browser --accessibility --accept-problems recordings/rooms.har.json
   ```

From then on a known problem is not red, and each new one is. A known problem that is gone is named and is not red: take it out of the file, or accept again. No run writes the file without `--accept-problems`, and a test that fails before its end writes none.

**The file** `recordings/rooms.har.json-accessibility.json` is for git. Whoever reviews it sees which problem is accepted on which page:

```json
{
  "about": "Accessibility problems that are known, so they do not make the test fail. Take out what is repaired.",
  "problems": [
    {
      "page": "/rooms/*",
      "rule": "label",
      "help": "Form elements must have labels",
      "link": "https://dequeuniversity.com/rules/axe/4.14/label",
      "place": "main form input",
      "count": 1
    }
  ]
}
```

It holds the recorded path of the page, with `*` in place of an id, and no HTML, no text and no value of the page. A path can hold a name, such as `/users/jane`: look at the file before you commit it. After a failed run, `error-context.md` in `.qadaddy/results/` holds the text of the page, as with each browser test.

**How a place is named.** By its HTML tags only, such as `main ul li input`. Ids, classes and names are left out, because they can change with each run or hold a value. So are `div` and `span` around the place, and the number of an element among others. Places with the same name are counted, and one more than known is new. The rows of a list or a table count as one row, so a list that grows is not a new problem. This also means:

- When one problem is repaired and another one comes at a place with the same name, the run stays green.
- A list whose rows are plain `div`s counts each row. Write `"count": "any"` into the file for it. `--accept-problems` keeps that.

**What is looked for:** the rules of WCAG 2.0, 2.1 and 2.2, levels A and AA. axe's own recommendations are not among them. What axe is not sure about is counted in one line and is never red.

**What is not looked at:**

- A frame from another site, or one in a sandbox. Whether the frame has a title is checked.
- What a click opened and the next one closed on the same page, such as a menu, and a second tab.
- What the test does not reach: it looks only at the pages of the recording.

**What stays shaky:** a message that goes away by itself can be there in one run and not in the next, and so can its problem. Contrast depends on the size and the colors that a page has at that moment. A newer version of axe can have new rules, so a run can become red after an update. With several browsers in one run, such as `-- --browser=all`, `--accept-problems` keeps what the last one found.

The page can change what axe says, because axe runs inside of it. So this is a check for a site of your own, and not a proof about the site of somebody else.

**On GitHub:** `qadaddy ci` does not write this. Put `--accessibility` behind `npx qadaddy run --browser` in the job `browser` by hand, and commit the file with the known problems. This was not tried on GitHub yet.

## When a test fails

`qadaddy run` writes one file for each recording that failed, with what it knows about the failure, and prints one line with the path. The file is for the AI tool you use, such as Claude Code.

1. Run the recordings. One fails:

   ```text
   qadaddy: recordings/rooms.har.json failed. For the AI tool that you use, .qadaddy/rooms.failure.md holds what is known about it. It shows no values, only names of fields, parts of addresses and kinds. Read it before you pass it on.
   ```

2. Read the file. It shows no values, only their kinds, such as `uuid` or `text, 42 characters`. Names made of ordinary words stay, and [such a word can be a real value](../extension/README.md#the-file-for-an-ai-tool).
3. Give it to your AI tool, best in the folder with the code of the API:

   ```text
   Read .qadaddy/rooms.failure.md and do what it says under "Your task".
   ```

**Your AI tool does not see what the site said**, such as `"error": "The name is in use"`. It sees `error: text, under 20 characters`. When the fields and the code of the API are not enough, it asks you. The message is in the output of the run, when the API refused the call. Pass on only the message: next to it, the output can hold personal data and secrets.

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
     Secret   QADADDY_PASSWORD (optional: the run takes the recorded value unless it is set)
   BASE_URL is the address of a test system that GitHub can reach, without a slash at the end. Each run makes real records there.

   Then commit .github/workflows/qadaddy.yml, package.json, package-lock.json and the recordings.
   ```

2. Set these values on GitHub. The command does not do it: it sends nothing. A secret marked optional is one that the recording holds: leave it unset and the run takes the recorded value, or set it to send another one. A recording that an older version saved with its secrets taken out needs each of its secrets, and they are not marked.
3. Commit the files. `npm ci` in the workflow then installs the same version of `qadaddy` as you have.

> [!WARNING]
> A committed recording shows its password, cookies and tokens to whoever can read the repository: in a public repository, to everyone. The command says so for each recording that holds them. Commit only a recording of a test account on a test system.

It never writes over a file. When the workflow is there already, it changes nothing and ends with 2. To add a recording later, add its line and its variables by hand, or move the file away and run the command again. A recording outside the repository is refused, because GitHub would not have it.

**When it runs.** On each push, once a day, and by hand with **Run workflow** under **Actions**. It has no run for pull requests from forks, which get no secrets.

- The time of day is the line `cron` in the file, in UTC: first the minute, then the hour. GitHub can be late, mostly at the start of an hour.
- The daily run and the button work only when the file is on the default branch. In a public repository GitHub stops the daily run after 60 days without activity.
- A push by Dependabot gets no secrets of Actions. Its run takes the recorded values, or stops and names a secret that a recording without its secrets needs. Set them under **Dependabot** too, or take its branches out: `push: { branches-ignore: ["dependabot/**"] }`.

**What it runs.** The API test, and the browser test as a job of its own when a recording has clicks in it. One run at a time, and the browser test after the API test, because they use the same test system.

- **A value that a test needs and that is not set:** the job names it and sends nothing. That is `BASE_URL`, and each secret of a recording that an older version saved with its secrets taken out.
- **A secret that the recording holds:** GitHub gives an empty value for one that is not set, so the job leaves it out and the test takes the recorded value. One that is set wins.
- **Records:** each run creates them, also the daily one. The command says how many stay behind, as far as the recording shows it. Calls with the mark **Use as clean-up** [delete them again](../extension/README.md#clean-up-after-a-run), but only in the API test.
- **Two recordings that count their addresses in another order,** such as one of a page with its API elsewhere and one of the page alone, cannot share a job. The command says so and writes nothing. Write the workflow for one of them, and copy a job for the other.
- **A variable that a test can do without,** such as `QADADDY_ROOM_ID` in a browser test, is not in the file. Add it under `env:`, next to the others.
- **A recording that begins after the sign-in** needs a live session in `QADADDY_COOKIE`, and that one runs out. Record from the sign-in page. [`qadaddy sign-in`](#sign-in-once) does not help here: nobody signs in by hand on GitHub, and its file stays on your computer.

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

The tool also installs from one file, for example to try a version that is not published yet. Run `npm ci` and then `npm pack` in the root of this repo. It builds the tool and makes `qadaddy-0.4.0.tgz`. Copy that file into your project and install it there:

```sh
cp ~/QADaddy/qadaddy-0.4.0.tgz .
npm install -D @playwright/test ./qadaddy-0.4.0.tgz
```

Commit the file too, or `npm ci` cannot find it. If your `.gitignore` has `*.tgz` in it, add it with `git add -f qadaddy-0.4.0.tgz`.

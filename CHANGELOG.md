# Changes

What each version of QADaddy brought, and what to do after an update. The command line tool and the Chrome panel have the same version number.

- **The tool:** `npm install -D qadaddy@latest` gets the newest version, and `npm ls qadaddy` shows the one you have.
- **The panel** is not on npm. After a `git pull`, [build it again](.github/README.md#updating).

## 0.4.0

Published on 25 December 2026.

0.3.0 was not published on npm. If you come from 0.2.0, read the part of 0.3.0 below too: all of it is in 0.4.0.

### What to do after the update

- **Read a script before you share it.** `qadaddy run` and `qadaddy generate` now make the same scripts as the panel: in a recording that holds its secrets, each password, cookie and token is the default of its variable, and a `QADADDY_` variable that you set wins. The same holds for the clicks test, the collection for Postman and Bruno, and the workflow of `qadaddy ci`. So the script or the collection holds the secrets too, and a recording that you commit shows them to whoever can read the repository. [#100](https://github.com/fontezbrooks/QADaddy/pull/100), [#101](https://github.com/fontezbrooks/QADaddy/pull/101), [#102](https://github.com/fontezbrooks/QADaddy/pull/102), [#104](https://github.com/fontezbrooks/QADaddy/pull/104)
- **You can stop setting `QADADDY_PASSWORD`** for such a recording. One that you set still wins, so a run that works today keeps working. [#100](https://github.com/fontezbrooks/QADaddy/pull/100), [#101](https://github.com/fontezbrooks/QADaddy/pull/101)
- **Write the workflow again with `qadaddy ci`** to run it without GitHub secrets. The new one takes the values of the committed recording, and a secret that is set in GitHub still wins. `qadaddy ci` marks such a secret `(optional: the run takes the recorded value unless it is set)`. [#102](https://github.com/fontezbrooks/QADaddy/pull/102)
- **Export the collection again** if you used **Save Postman values**. That button is gone: the collection holds the values itself and runs with `npx newman run` and no other file. [#104](https://github.com/fontezbrooks/QADaddy/pull/104)
- **Expect 2, not 1, from `qadaddy run` of a cleaned file** with a variable that is not set. A file that 0.2.0 or older saved with its secrets taken out now stops before the first test, names each missing variable and ends with 2, also with `--twice`, as `--refusals` and `--browser` already did. Before, the test started and ended with 1. [#106](https://github.com/fontezbrooks/QADaddy/pull/106)

### New for every recording

- **Every output signs in first.** The panel, `qadaddy generate` and `qadaddy run` name the step that signs in, such as `Step 1 signs in: POST /api/auth/sign-in/email.` The two commands print it on stderr, and `run` prints it once for each recording, before the tests start. When the site refuses that step with 401 or 403, each output stops there and says why, with no value: `The sign-in (step 1) was refused with 401. The recorded password may have changed: set QADADDY_PASSWORD, or record again.` [#103](https://github.com/fontezbrooks/QADaddy/pull/103), [#116](https://github.com/fontezbrooks/QADaddy/pull/116)
- **A sign-in form that reloads the whole page** is recorded and replayed in each output, with a new token from the page on each run. When the page has more than one form, the scripts find the sign-in form by its address, else by its field names, else by its place. The clicks test checks the status of those page loads and fails at once on a wrong one. [#105](https://github.com/fontezbrooks/QADaddy/pull/105), [#108](https://github.com/fontezbrooks/QADaddy/pull/108), [#113](https://github.com/fontezbrooks/QADaddy/pull/113)
- **Calls that ended before Start** on the open page are recorded too. [#99](https://github.com/fontezbrooks/QADaddy/pull/99)
- **A site with no sign-in keeps every call.** A session cookie that a page load handed out no longer counts as a sign-in, so no output asks for `QADADDY_COOKIE` for it, and the OpenAPI draft names no sign-in. A program file at the end of a path, such as `/index.php`, stays in the path and no longer becomes `{id}`. [#99](https://github.com/fontezbrooks/QADaddy/pull/99)

### New commands

- **`qadaddy sign-in <file>`** is for a sign-in that no recording can replay: a one-time code, a passkey, a sign-in through another site, or a recording that starts after the sign-in. It opens a browser window at the first page of the recording. Sign in there in any way, and close the window. The session is saved in `.qadaddy/session.json`, which git ignores. The command ends with 0 when the session is saved, and with 2 when it is not. [Sign in once](docs/command-line.md#sign-in-once). [#111](https://github.com/fontezbrooks/QADaddy/pull/111)
- **`qadaddy run` uses the saved session.** It sends its cookies as `QADADDY_COOKIE` where the script would send the recorded cookie, and the Playwright test and the clicks test of such a recording start with the session. A `QADADDY_COOKIE` that you set wins, and a recording that signs in by itself still signs in on each run. When a run that used the session fails with 401 or 403, it says to sign in again with `qadaddy sign-in`. [#111](https://github.com/fontezbrooks/QADaddy/pull/111), [#117](https://github.com/fontezbrooks/QADaddy/pull/117), [#118](https://github.com/fontezbrooks/QADaddy/pull/118)

Not in this list: a fix of how the panel draws its list after Stop, which only a test could see ([#98](https://github.com/fontezbrooks/QADaddy/pull/98)), and changes to tests, CI and docs only ([#96](https://github.com/fontezbrooks/QADaddy/pull/96), [#97](https://github.com/fontezbrooks/QADaddy/pull/97), [#107](https://github.com/fontezbrooks/QADaddy/pull/107), [#109](https://github.com/fontezbrooks/QADaddy/pull/109), [#110](https://github.com/fontezbrooks/QADaddy/pull/110), [#112](https://github.com/fontezbrooks/QADaddy/pull/112), [#114](https://github.com/fontezbrooks/QADaddy/pull/114), [#115](https://github.com/fontezbrooks/QADaddy/pull/115)).

## 0.3.0

### What to do after the update

Scripts and tests that you already have keep working as they are. `qadaddy run` makes its tests anew from the recording each time, so the first three points hold for it at once.

- **Set the variables that are new.** More request headers now count as secrets: `apikey`, `X-Session-Id`, `X-Signature`, and any other one with a value that looks like a key, also a long id. Each is read from a variable, such as `QADADDY_APIKEY` or `QADADDY_X_SESSION_ID`. When one is missing, a run stops before its first call and names it. `npx qadaddy generate <file>` shows them all at the top of the test. Add them to the secrets of your workflow too. [#64](https://github.com/fontezbrooks/QADaddy/pull/64), [#68](https://github.com/fontezbrooks/QADaddy/pull/68)
- **Take out `QADADDY_X_IDEMPOTENCY_KEY`.** It is no longer read. Each run sends a new key in `Idempotency-Key` and `X-Idempotency-Key`. [#64](https://github.com/fontezbrooks/QADaddy/pull/64), [#68](https://github.com/fontezbrooks/QADaddy/pull/68)
- **Expect another result from `--refusals`** when a secret header is the only key of a call. With one such as `sid`, the call is now tested without it, so the test can find something new. `X-Idempotency-Key` is no key any more. A recording with nothing else has nothing to test and ends with 2. [#65](https://github.com/fontezbrooks/QADaddy/pull/65), [#68](https://github.com/fontezbrooks/QADaddy/pull/68)
- **Record again what can hold a secret.** A file that the panel of 0.2.0 or older saved can still have one in a header such as `X-Session-Id` or `X-Signature`, in the name of a header or a cookie, or in the fields you chose not to check. A script made from it with that version can have it too. Opening the file and saving it again does not take it out: record again, or take it out by hand. When the file is in git, the secret stays in the history, so replace the secret itself. [#68](https://github.com/fontezbrooks/QADaddy/pull/68), [#92](https://github.com/fontezbrooks/QADaddy/pull/92), [#93](https://github.com/fontezbrooks/QADaddy/pull/93)
- **Update the tool together with the panel.** An older tool opens a recording of the new panel, but it does not know the ticks for unique names and for the clean-up. It then sends the recorded values, and each `DELETE` at its recorded place.

### New for every recording

- **Names that must be unique.** Tick a name under **Typed values** in the panel and save. Each run then sends it with a new ending, such as `Boardroom qadaddy-7f3a9c`, so a second run is not refused. The browser test does not follow the ticks. [How it works](extension/README.md#unique-test-data). [#72](https://github.com/fontezbrooks/QADaddy/pull/72)
- **Clean-up after a run.** Tick **Use as clean-up** on a recorded `DELETE` and save. The run sends it after the last step, also when a step failed, and only for a record that the same run made. The browser test and the refusal test do not follow the mark. [How it works](extension/README.md#clean-up-after-a-run). [#74](https://github.com/fontezbrooks/QADaddy/pull/74)
- **The headers that the page added are sent,** also `apikey`, `Prefer` or `api-version`. Before, most headers without `X-` were dropped without a word, and a site that needs one refused the call. Headers that cannot be sent a second time, such as `DPoP` and `If-Match`, are left out, with a line in the script. [All the rules](extension/README.md#request-headers). [#64](https://github.com/fontezbrooks/QADaddy/pull/64)

### New commands

- **`qadaddy run --twice <file...>`** runs the API tests two times and names each step that works only once. [#71](https://github.com/fontezbrooks/QADaddy/pull/71)
- **`qadaddy run --browser --visual <file...>`** compares a picture of each page with the one of the first run. The first run makes the pictures and ends with 1. [How the pages look](docs/command-line.md#how-the-pages-look). [#87](https://github.com/fontezbrooks/QADaddy/pull/87)
- **`qadaddy run --browser --accessibility <file...>`** looks for accessibility problems on each page with axe, and fails on new ones. It needs `npm install -D @axe-core/playwright`. `--accept-problems` writes down the ones that have to wait. axe finds only a part of the problems. [Accessibility problems](docs/command-line.md#accessibility-problems). [#89](https://github.com/fontezbrooks/QADaddy/pull/89)
- **`qadaddy ci <file...>`** writes a workflow for GitHub Actions and prints which variables and secrets to set there. When you copied a workflow from the README of an older version, remove that one, or the tests run two times. [On every push](docs/command-line.md#on-every-push). [#78](https://github.com/fontezbrooks/QADaddy/pull/78)
- **A file for your AI tool.** When an API test fails, `qadaddy run` writes `.qadaddy/<name>.failure.md`. It says what is known about the failure, with names and kinds and without values. `qadaddy` sends it nowhere. [When a test fails](docs/command-line.md#when-a-test-fails). [#79](https://github.com/fontezbrooks/QADaddy/pull/79), [#88](https://github.com/fontezbrooks/QADaddy/pull/88)

### New outputs

Each is a choice or a button in the panel, and a format of `qadaddy generate <file> --format ...`:

| Output | In the panel | Format |
| --- | --- | --- |
| [A load test](docs/outputs.md#as-a-load-test) for k6 2.0 or newer, in which many users repeat the chain. For a test system only. [#76](https://github.com/fontezbrooks/QADaddy/pull/76) | **Load test (k6)** | `k6` |
| [The recorded answers](docs/outputs.md#as-mocks-for-a-page-test) for Playwright's `routeFromHAR()`, so that a test of a page runs without its API. [#90](https://github.com/fontezbrooks/QADaddy/pull/90) | **Export mocks** | `mocks` |
| [A first draft of an OpenAPI file](docs/outputs.md#as-a-draft-of-an-openapi-file), from one or more recordings. [#91](https://github.com/fontezbrooks/QADaddy/pull/91) | **Export OpenAPI** | `openapi` |
| [A collection](docs/outputs.md#as-a-collection-for-postman-and-bruno) that Postman and Bruno import. [#94](https://github.com/fontezbrooks/QADaddy/pull/94) | **Export Postman** | `postman` |

## 0.2.0

Published on 18 December 2026.

- **New:** `qadaddy run --browser` repeats the recorded clicks in a browser, and `qadaddy run --refusals` checks that the API refuses what it must refuse. `generate` prints both, with the formats `browser` and `refusals`.
- **After the update:** the names of the variables begin with `QADADDY_`, so `PASSWORD` is now `QADADDY_PASSWORD`. `BASE_URL` stays. Scripts that you already have keep their names. [#62](https://github.com/fontezbrooks/QADaddy/pull/62)

## 0.1.0

Published on 16 December 2026. The first version: `qadaddy run` sends recorded calls as Playwright API tests, and `qadaddy generate` prints them as a Playwright, TypeScript or bash script.

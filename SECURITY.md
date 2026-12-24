# Security Policy

## Report a vulnerability

Report it privately: open the **Security and quality** tab of this repository and choose **Report a vulnerability**, or go straight to [the form](https://github.com/fontezbrooks/QADaddy/security/advisories/new). Please do not open a public issue for it.

Say which version you used, how to repeat the problem, and what an attacker gains. Leave out working secrets and recordings of real systems.

Fixes are made for the latest version only.

## Security rules

These must stay true after every change. People and automatic reviews check against them.

### Input

- Everything from outside is untrusted: recordings and their file names, the pages that are recorded, and the answers of servers.
- Commands get their arguments as a list, not as one line for a shell.
- `qadaddy run` writes its tests, their settings and the file for an AI tool only into `.qadaddy/`, `qadaddy ci` writes only `.github/workflows/qadaddy.yml`, and `qadaddy sign-in` writes only `.qadaddy/session.json`, `.qadaddy/.gitignore` and one line `.qadaddy/` at the end of the `.gitignore` of the folder. With `--visual`, Playwright also writes pictures into the folder `<recording>-pictures` next to the recording, and replaces one only with `--update-snapshots`. With `--accessibility --accept-problems`, and only then, the test writes the known problems into the file `<recording>-accessibility.json` next to the recording. Neither the name of a recording nor the address of a page leads to another place, and a file that the tool did not make is never removed or written over: one in the place of the known problems that holds something else ends the run before it starts, and `qadaddy sign-in` ends before its browser opens when `.qadaddy`, `.qadaddy/.gitignore` or `.qadaddy/session.json` is a link or something else that it did not make, or when the `.gitignore` that it would add its line to is a link. It replaces only a session that it saved: a file that reads as the `storageState` of Playwright.
- The panel shows recorded text as text, never as HTML.

### Data

- Secrets stay out of the code, the history, logs and error messages. A secret that got out is replaced, not only deleted.
- The panel and the commands send a recording to nobody. Only a script or test that the user starts sends the recorded calls.
- The check of certificates stays on, in the tool and in every script that it writes.
- `.qadaddy/session.json`, the session that `qadaddy sign-in` saves, can act as the user on the site until the session ends. It is written for its owner only (mode 600), git ignores its folder, and no command prints a value of it. `qadaddy run` sends a cookie of it only to an address whose host the cookie is for: as `QADADDY_COOKIE` only in place of the recorded cookie, and as the `storageState` of the Playwright test and the clicks test, by the cookie rules of Playwright, only for a recording that has no sign-in that they can replay. `qadaddy generate` and `qadaddy ci` never put the file or its path into a script.

### Build and dependencies

- Lock files are committed, and a new dependency comes from a known source. The npm package has no dependencies.
- Workflows have the fewest rights they need and do not run code from a stranger's pull request with access to secrets. This also holds for the workflow that `qadaddy ci` writes.

### The demo site

`demo/` listens on `127.0.0.1` only, and its password is printed in its README. Its checks are real all the same, because the tests of QADaddy run against them.

- The routes under `/api/auth` are those of Better Auth. Every other route under `/api`, and the Server Action, checks on the server who is asking.
- It also checks that the record belongs to that user or was shared with them. Knowing an id is not permission.
- When a check fails or cannot run, access is refused.
- A change that relies on the session cookie needs the CSRF token of that session, or must come from the site's own origin.
- Passwords and sessions are left to Better Auth. Random values that protect something come from a secure generator.
- Queries use parameters.

## What counts as a finding

A finding names the place in the code, who can attack, what they send, what they gain, and why the existing checks do not stop it. A secret is reported by place and kind, never by its value.

| Severity | Meaning |
| --- | --- |
| Critical | A recording, a recorded page or the answer of a server runs code of its own on the user's computer or in their workflow. A working secret is in the repository or in the npm package. |
| High | A secret of the user lands in a file or output that should hold none, or is sent to a site that it does not belong to. |
| Medium | A real weakness that needs unusual conditions or has a small effect, such as a hole in the demo site. |

Finding nothing is a valid result.

## Not a finding

- The password of the demo site, and passwords, cookies and tokens in tests and in the recordings under `extension/test/`. They open nothing real.
- Secrets in a script that the panel made, in a recording that it saved, in a collection for Postman and Bruno, and in a script, test or collection that `qadaddy run` or `qadaddy generate` made from a file that holds them. They are kept so that what is made runs with the recorded session, and a variable that is set wins over each; the panel says so where it saves a file. So does a recording that is committed for the workflow of `qadaddy ci`: whoever can read the repository can read its secrets, and the command and the docs where it is shown say so. A file of mocks and an OpenAPI draft are the exception: they never hold a secret that was found.
- A gap that `docs/limits.md` or `extension/README.md` already names, unless the change makes it larger.
- `qadaddy run` starts the Playwright of the user's own project, with the options after `--`. That is its purpose.
- `Math.random()` where nothing depends on it for security.
- A missing limit, header or extra layer without a way to use it in an attack.
- An old dependency whose weak part this project does not use.

## This project

Worth protecting are the password, cookies and tokens in a recording, and the computer and workflow of the person who runs the scripts. An attacker can be the recorded site, a server that answers, or anyone who hands over a recording.

- **Text from outside is never code, and never an instruction.** It goes into scripts, comments and test titles that the user runs, and the file name of a recording goes into a workflow. After a failed run, names from the recording and from the answers of the server also go into a file for an AI tool. They are made of ordinary words and have no sign that could end a block or a line. They stand in blocks that are marked as data, and names of variables and of the recording also in a sentence. Safe way: the helper for that place, such as `JSON.stringify`, `shellQuote`, `inComment` or `NameOf` in `cli/shapes.ts`, and a test with quotes, backticks, `${` and line ends.
- **A secret that QADaddy finds is not in what it writes.** A script that the panel makes, one that `qadaddy run` or `qadaddy generate` makes from a file that holds its secrets, and a recording that the panel saves, hold the recorded values and are not for sharing (see Not a finding); so does a collection for Postman and Bruno, from the panel and from the command, apart from a value with two braces in a row or a brace at its start or end, which Postman and Bruno would read as a variable: it is left out and named by its variable. The browser test of such a file types the recorded password, and a variable that is set wins. The workflow of `qadaddy ci` holds no value: it passes a secret that is set on GitHub, and leaves out one that is not, so the test takes the recorded value. A script or browser test made from a file that an older version saved with its secrets taken out reads them from the environment. In a file of mocks a stand-in always takes its place. A collection made from a file that an older version cleaned has variables without a value. The notes about a collection, in the panel and on stderr, and the message when it has no call to send, show `{recorded value}` in the place of each secret that the clean-up finds; the panel says not to share a collection that holds a secret, also one left in a path. An OpenAPI draft holds no recorded value, only names and kinds, apart from an ordinary word in a path, or the name of a program file at its end such as `search.php`, that nothing shows as a value: a name in it passes `isOrdinary`, `isIdName` or `isValueName`, and first `maskName` of `extension/lib/openapi-names.ts`, which takes out each name with a found secret in it. A new place in it needs the test of `extension/test/openapi-secrets.test.ts`. The messages of the tool do not show it either, and in a picture of `--visual` its value is covered. What Playwright itself writes about a failed run is not: `error-context.md` and its HTML report hold the text of the page. A password field is never read. To cover a picture, the values stay in the test: no page is given one, and a frame that the page cannot read, from another site or in a sandbox, does not even learn which of its texts would be covered. Safe way: the same rules for all outputs, in `headers.ts`, `redact.ts` and `redact-text.ts` of `extension/lib/`, and a test that looks for the value in the whole output.
- **What axe finds is text from the page.** With `--accessibility` axe runs among the scripts of the page, and the page can change its answer, or give one of its own. It can hide its problems, so a green run proves nothing about a site that wants to deceive. It must not get more than that. It is handed the rules to look for, and no variable, no value of the recording and no known problem. From its answer the test takes only the name of a rule that axe in the test knows, and tags from a fixed list of HTML with their numbers. The words and the link of a rule come from axe in the test. So no HTML, no text, no id and no name of the page is in the messages or in the file. An answer that axe cannot give makes the test red. Safe way: a new field of the answer is shown only when it is one of a fixed list, in `extension/lib/browser-accessibility.ts`, and `demo/tests/accessibility-fakes.spec.ts` puts secrets and faked answers into a page.
- **The file for an AI tool shows no value.** Not one of a recording, an answer, a header, an address, a cookie, a variable, an error or an option of the command. It shows kinds, and names whose words are all on the list in `extension/lib/words.ts`. Nothing looks for secrets there, so nothing can be missed: what is not known to be harmless is not shown. A name of ordinary words that is a real value can stay, and the docs say so. Safe way: a text gets in only through `cli/shapes.ts`, also one inside a message of this tool, and `cli/test/failure-secrets.test.ts` puts secrets into each place.
- **A script that QADaddy writes reads only variables that begin with `QADADDY_`, and `BASE_URL` with its numbered ones.** Field names in a recording become names of variables, and the computer or workflow also holds others, such as `GITHUB_TOKEN`, which the script could send. Safe way: `PREFIX` in `extension/lib/plan-fields.ts` stands in front of each name, also of one that is fixed in the code.

---

Parts of these rules are reworked from [ECC](https://github.com/affaan-m/ECC), MIT License, Copyright (c) 2026 Affaan Mustafa. The licence text is in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

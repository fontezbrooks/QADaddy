# QADaddy

QADaddy is meant to become an all in one QA tool. Today it does one part of that: it records the API calls of a page and your clicks behind them, and tests the API with them. A browser test can repeat the clicks. It does not check what the page shows.

A Chrome DevTools panel that records the API calls a page makes while you use it, then writes a script that replays the whole chain. The script takes ids from earlier responses and passes them to later requests, so a second run creates new records instead of reusing the recorded ones. You get TypeScript (`fetch`), bash (`curl` and `jq`), a Playwright API test, or a Playwright browser test that repeats your clicks (`@playwright/test`).

![The QADaddy panel after recording on the demo site: 15 requests starting with the sign-in, two of them left out of the script, then five detected links (two ids and the CSRF token header of each write) and the generated bash script. Above the list it says that the recording was saved and that 4 secrets were removed](../docs/panel.png)

The panel above shows a recording made on the demo site: sign in, create a clock, create a room, add the clock to the room. With the list refreshes removed, the script it writes is:

```bash
echo '1. POST /api/auth/sign-in/email' >&2
BODY=$(jq -c --arg v1 "$EMAIL" --arg v2 "$PASSWORD" 'setpath(["email"]; $v1) | setpath(["password"]; $v2)' <<<'{"email":null,"password":null}')
R1=$(call -X POST "${BASE_URL}/api/auth/sign-in/email" \
  -b "$JAR" -c "$JAR" \
  -H 'Content-Type: application/json' \
  -H "Origin: ${BASE_URL}" \
  --data-raw "$BODY")

echo '2. GET /api/csrf' >&2
R2=$(call -X GET "${BASE_URL}/api/csrf" \
  -b "$JAR" -c "$JAR")
R2_DATA_CSRFTOKEN=$(jq -er '.data.csrfToken' <<<"$R2")

echo '3. POST /api/assets' >&2
R3=$(call -X POST "${BASE_URL}/api/assets" \
  -b "$JAR" -c "$JAR" \
  -H 'Content-Type: application/json' \
  -H "Origin: ${BASE_URL}" \
  -H "X-CSRF-Token: ${R2_DATA_CSRFTOKEN}" \
  --data-raw '{"type":"clock","name":"Lobby clock","timezone":"America/Chicago"}')
R3_DATA_ID=$(jq -er '.data.id' <<<"$R3")

echo '4. POST /api/rooms' >&2
R4=$(call -X POST "${BASE_URL}/api/rooms" \
  -b "$JAR" -c "$JAR" \
  -H 'Content-Type: application/json' \
  -H "Origin: ${BASE_URL}" \
  -H "X-CSRF-Token: ${R2_DATA_CSRFTOKEN}" \
  --data-raw '{"name":"Boardroom"}')
R4_DATA_ID=$(jq -er '.data.id' <<<"$R4")

echo '5. POST /api/rooms/{rooms4.data.id}/assets' >&2
BODY=$(jq -c --arg v1 "$R3_DATA_ID" 'setpath(["assetId"]; $v1)' <<<'{"assetId":null}')
R5=$(call -X POST "${BASE_URL}/api/rooms/${R4_DATA_ID}/assets" \
  -b "$JAR" -c "$JAR" \
  -H 'Content-Type: application/json' \
  -H "Origin: ${BASE_URL}" \
  -H "X-CSRF-Token: ${R2_DATA_CSRFTOKEN}" \
  --data-raw "$BODY")
```

The room id in the last URL and the asset id in its body come from the two responses before it, and the CSRF token each write sends in a header comes from the `GET /api/csrf` response. The password is left out and read from the `PASSWORD` environment variable, and the session cookie the sign-in sets is kept in `$JAR` and sent on the later steps.

## Install

Needs Chrome 110 or newer, and Node 22.18 or newer to build it. The extension asks for no permissions.

1. Build it, in the root of this repo. This makes the folder `dist/extension/`:

   ```sh
   npm ci && npm run build
   ```

2. Open `chrome://extensions`.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and choose the `dist/extension/` folder of this repo.
5. If DevTools is already open on a tab, close and reopen it. The panel is added when DevTools opens.

### After a `git pull`

Chrome loads what was built, so build again after each pull. A git hook can do that for you. Turn it on once:

```sh
git config core.hooksPath .githooks
```

From then on each `git pull` builds the panel, and first runs `npm ci` when `package-lock.json` changed. When a build fails, the hook says so and the panel of the build before stays. Without the hook, run `npm run build` yourself. Then close and reopen DevTools.

## Quick start: record, copy, run

Needs Node 22.18 or newer (on Node 23: 23.6 or newer), and `curl` and `jq` for the bash script.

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
6. Click **Stop recording**, choose **TypeScript**, **bash**, **Playwright test**, **Browser test** or **Refusal test**, and click **Copy**.
7. Save the script as `chain.mts` or `chain.sh` and run it with the password. The panel shows the command above the script. It signs in by itself and asks the site for the CSRF token of its new session:

```sh
PASSWORD='demo-password' bash chain.sh
PASSWORD='demo-password' node chain.mts
```

Plain `node` runs the TypeScript script: no flag and nothing to install. Keep the `.mts` ending. Node then reads the file as a module in every folder, while a `.ts` file fails next to a `package.json` that says `"type": "commonjs"`. Do not use `npx ts-node`: it fetches TypeScript 7, which ts-node 10 does not work with, and fails before the script starts (`Cannot read properties of undefined (reading 'fileExists')`).

Run it again and you get a second clock and a second room with new ids.

The site trusts `http://localhost:3000` only, so leave `BASE_URL` alone or set it to exactly that. The production build (`npm run build`, then `npm start`) allows 3 sign-ins in 10 seconds; a fourth stops the script with a 429.

### As a Playwright test

Choose **Playwright test** to get the same chain as one `@playwright/test` test. It sends the requests with Playwright's own request context and opens no browser. Each request is a named step that checks the recorded status and that the answer still has the recorded fields, with the same types. An id or token that a later step needs is checked in the step that returns it:

```ts
  const rooms4 = await test.step("4. POST /api/rooms", async () => {
    const response = await request.post(`${BASE_URL}/api/rooms`, {
      headers: { "Content-Type": "application/json", Origin: BASE_URL, "X-CSRF-Token": String(csrf2.data.csrfToken) },
      data: { name: "Boardroom" },
    }).catch(reasonOnly);
    expect(response.status(), await refusal(response)).toBe(201);
    const body = await response.json().catch(() => null);
    expect(body?.data?.id ?? "", "data.id, which step 5 sends").not.toBe("");
    expect(fieldChanges([body], {"data":{"id":"string","name":"string","assetIds":[],"createdAt":"string"}}, ""), "fields that changed since the recording").toEqual([]);
    return body;
  });
```

Save it as `chain.spec.ts` in the test folder of a project that has `@playwright/test` 1.50 or newer, and run the command the panel shows. Without such a project, make one first:

```sh
mkdir chain-test && cd chain-test
npm init -y && npm install -D @playwright/test
# save the test here as chain.spec.ts
PASSWORD='demo-password' npx playwright test chain.spec.ts
```

When the site stops returning `assetIds`, the status is still 201, but the test fails at step 4 and says `data.assetIds is missing`. Values are never compared, so new ids and dates are fine. To leave a field out, type its path into **Fields not to check** above the test, for example `data.assetIds`. [All the rules](../extension/README.md#field-checks).

It clicks nothing and tests no page: it sends the API calls only. The [browser test](#as-a-browser-test) clicks. What the test checks and prints, and which settings of your project it follows, is in [extension/README.md](../extension/README.md#the-playwright-test).

### As a browser test

Record with **Record clicks** ticked, from the sign-in page, and choose **Browser test**. You get one `@playwright/test` test that opens a real browser, repeats your clicks and typing, and after each click checks the calls it made: the status, the fields, and the ids in the address.

```ts
  await test.step("Click \"Create asset\"", async () => {
    const [response] = await answersTo(calls, [`POST ${BASE_URL}/api/assets`], async () => {
      await page.getByRole("button", { name: "Create asset", exact: true }).click();
    });
    expect(response.status(), await refusal(response)).toBe(201);
    const body = await bodyOf(response);
    expect(fieldChanges([body], {"data":{"id":"string","type":"string","name":"string","timezone":"string","createdAt":"string"}}, ""), "fields that changed since the recording").toEqual([]);
  });
```

Copy it into the test folder of a Playwright project as `clicks.spec.ts`. It needs a browser:

```sh
npx playwright install chromium
PASSWORD='demo-password' npx playwright test clicks.spec.ts
```

When someone breaks `POST /api/rooms`, the test fails at `Click "Create room"` and says what was wrong with the call behind it.

![The panel with Browser test chosen, after a sign-in, a new clock and a new room on the demo site. Above the test stand the command that runs it, with a place for PASSWORD, and a line that says the test can fail when the page shows repeated rows](../docs/panel-browser-test.png)

**What is missing for now:**

- **Rows without an id.** Every room on the demo has its own **Add** button. The test finds the right one by the id of the room, so the chain runs again and again. Where a row holds no id, the test takes the same number in the list and the report warns when the number of rows has changed.
- **Files saved before this version** hold clicks but not how to find the elements. For those the output is a comment that says so. Record again.

How elements are found, which calls are checked and what Playwright stores is in [extension/README.md](../extension/README.md#the-browser-test).

### As a refusal test

Choose **Refusal test** to check that the API refuses what it must refuse. You get one `@playwright/test` test. It sends the recorded calls, and next to them the same calls with one thing missing:

| What is wrong | What it looks for |
|---|---|
| No sign-in: no cookie, no token, no key | Anyone can read or change something |
| No CSRF token on a write, but signed in | Another website can make the browser of a signed-in user send the call |
| Another user, signed in with a second account, asks for a record that the run has just made | One user can read or change what belongs to another |

```sh
PASSWORD='demo-password' EMAIL_2='second@example.com' PASSWORD_2='...' npx playwright test refusals.spec.ts
```

**Use it on a test system only, with two accounts made for testing that share nothing.** A call that should be refused and is not does its work. Writes that name no record, such as one that saves a setting, are left out. A setting that has an id of its own can still be changed: in a recording it looks like a new record. On the demo site, make the second account on the sign-in page.

When a site lets another user change a room, the run fails and says:

```
Step 13, POST /api/rooms/*/assets, was NOT refused as another user.
It was sent by the second user, signed in with EMAIL_2, with the record of the first user from step 10, and the site answered 201. A refusal is 403 or 404.
If that is a mistake of the site, it is a security bug: one user can change what belongs to another user.
If this record is meant to be open to other users, or both accounts are in one team, add this to "Calls not to check" in the QADaddy panel and save the recording again:
  other user: POST /api/rooms/*/assets
```

Without a second account the other two kinds run, and the report has a skipped test that names the missing variables.

The panel says how many of the recorded calls are tested, how many are the same as a tested one, and which are left out and why. It also says when the recording holds no sign-in, and what that means.

![The panel with Refusal test chosen: boxes for the statuses that count as a refusal and for the calls not to check, a line that says how many calls are sent of each kind, and the command with a place for both accounts](../docs/panel-refusals.png)

Which calls are tested and what counts as refused is in [extension/README.md](../extension/README.md#the-refusal-test).

### See which click made which call

**Record clicks** is ticked when you open the panel. While you record, the list then also shows what you did on the page: the clicks, the texts you typed, the choices in a list and the ticks. Under each stand the calls it made. So you see at once that **Create room** sent `POST /api/rooms` and then loaded both lists again.

![The panel after recording on the demo site with Record clicks on. Under Click "Sign in" stand the sign-in call and the page's first calls, under Click "Create asset" the token call and POST /api/assets, under Click "Create room" the call POST /api/rooms. The password is shown as "the value of PASSWORD"](../docs/panel-clicks.png)

- **Only the [browser test](#as-a-browser-test) uses them.** The TypeScript, bash and Playwright outputs are the same with the box on or off.
- **A password is never read.** The list says `Type the value of PASSWORD in "Password"`, with **Redact secrets** on or off.
- **Other texts you type are kept** as you typed them, in the list and in a saved file. Record with a test account.
- `×` takes an action out of the list. It does not change the requests.
- Untick the box before you start, and QADaddy does not touch the page.

What is noted and what is missed is in [extension/README.md](../extension/README.md#recorded-clicks).

### Save it for later

Closing DevTools loses a recording. To keep it:

1. Record with a **test account**. A saved file holds names, email addresses and everything else the API answered.
2. Click **Stop recording**, then **Save**. Chrome downloads `localhost-3000.har.json`, named after the address of the first request.
3. Read the line under the buttons. It says how many secrets were removed. On the demo site there are four: the password, the session cookie, the token in the sign-in answer and the CSRF token.
4. Later, open the **QADaddy** tab on any page, click **Open** and choose the file. The requests, the clicks, the links you unticked and the origins are back, and the scripts are the same as before.

The file holds the requests in the list. One you removed with `×`, or one that **Origins to keep** hides, is not in it.

A secret is found by its name, so one under a name QADaddy does not know (`pin` in something you typed, or a token in the path of a link) stays in the file. So does one that the site sends back in another encoding, such as base64. Look through the file before you share it. [What is removed and what stays](../extension/README.md#saved-recordings) has the whole list.

The file is a HAR, the usual format for recorded browser traffic, so Chrome's Network tab can import it. The other way round works too: **Open** takes a HAR that the Network tab exported. Nothing is removed from such a file until you save it.

## Run recordings from the command line

`qadaddy` is a small command line tool in this repo. It turns saved recordings into scripts and runs them, without the panel: as API tests, or as clicks in a browser. It needs Node 22 or newer. It is [on npm](https://www.npmjs.com/package/qadaddy).

1. Install it with Playwright, in the project that will hold the tests. API tests need no browser:

   ```sh
   cd ~/my-project
   npm install -D qadaddy @playwright/test
   ```

   In a new folder, run `npm init -y` first, and put `node_modules/` into its `.gitignore`. To install without npm's registry, see [Without npm](#without-npm).
2. Put your [saved recordings](#save-it-for-later) into a folder of the project:

   ```sh
   mkdir -p recordings
   mv ~/Downloads/localhost-3000.har.json recordings/rooms.har.json
   ```

3. Start the site the recording was made on, and run them all:

   ```sh
   PASSWORD='demo-password' npx qadaddy run recordings/*.har.json
   ```

Each recording is one test. The command ends with Playwright's exit code: 0 when all pass, 1 when one fails. When the command itself is wrong, it starts nothing, says why in one line and ends with 2.

- **Another address:** set `BASE_URL`, for example `BASE_URL='https://staging.example.com'`, without a slash at the end.
- **In a browser:** `--browser` repeats the recorded [clicks](#as-a-browser-test) instead of the calls alone. Install the browser once:

  ```sh
  npx playwright install chromium
  PASSWORD='demo-password' npx qadaddy run --browser recordings/*.har.json
  ```

  A file without clicks ends it with 2, and so does a value that is not set, such as `PASSWORD`, or a missing browser. Then nothing is started.
- **What must be refused:** `--refusals` runs the [refusal test](#as-a-refusal-test). It sends calls that should be refused, so use a test system only, with accounts made for testing:

  ```sh
  PASSWORD='demo-password' EMAIL_2='second@example.com' PASSWORD_2='...' npx qadaddy run --refusals recordings/*.har.json
  ```

  Without `EMAIL_2` and `PASSWORD_2` it says what it did not test. With the same account twice it ends with 2.
- **Another database:** a room that was there before the recording has a variable at the top of the browser test, such as `ROOM_ID`. Set it to the id of a room in that database. Without it the test looks for the recorded one.
- **Variables:** each recording asks for the ones it needs, such as `PASSWORD`. All recordings of one command read the same ones, so two accounts need two commands, one after the other.
- **Options for Playwright** go after `--`:

  ```sh
  PASSWORD='demo-password' npx qadaddy run recordings/*.har.json -- --reporter=junit
  ```

- **Only the script:** `generate` prints it, as a Playwright test or in another format. It is the text the panel shows with **Redact secrets** on:

  ```sh
  npx qadaddy generate recordings/rooms.har.json > chain.spec.ts
  npx qadaddy generate recordings/rooms.har.json --format bash > chain.sh
  ```

  The formats are `playwright`, `typescript`, `bash`, `browser` and `refusals`.

`run` writes the tests into a folder `.qadaddy/` next to your `package.json`, which git ignores. The settings of your own `playwright.config.ts` are not used. What is in the folder is in [extension/README.md](../extension/README.md#what-the-command-line-tool-writes).

### On every push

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
          PASSWORD: ${{ secrets.PASSWORD }}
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
          PASSWORD: ${{ secrets.PASSWORD }}
```

Both values must be set. Without `BASE_URL` the run fails with `Invalid URL`. Set them in the repository under **Settings**, **Secrets and variables**, **Actions**: `PASSWORD` as a secret and `BASE_URL` as a variable. `BASE_URL` has to be an address that GitHub can reach, so not `localhost`, and a test system, because each run creates real records.

These workflows have not run on GitHub yet. Their commands were tried in a clean folder on a Mac, except `--with-deps`, which is for Linux.

### Without npm

The tool also installs from one file, for example to try a version that is not published. Run `npm ci` and then `npm pack` in the root of this repo. It builds the tool and makes `qadaddy-0.1.0.tgz`. Copy that file into your project and install it there:

```sh
cp ~/QADaddy/qadaddy-0.1.0.tgz .
npm install -D @playwright/test ./qadaddy-0.1.0.tgz
```

Commit the file too, or `npm ci` cannot find it. If your `.gitignore` has `*.tgz` in it, add it with `git add -f qadaddy-0.1.0.tgz`.

## On your own site

Many sites have their page on one address and their API on another, for example `https://app.example.com` and `https://member-api.example.com`. **Origins to keep** starts with the address of the page, so the panel first hides the calls to the API. It says how many it hides and to which addresses. Click **Keep** next to the address of the API and its calls appear at once, without recording again.

![The panel after a recording on a page whose API is on another address: no requests kept, 6 hidden requests to the API's address and 1 to a statistics address, each with a Keep button](../docs/panel-hidden.png)

Addresses you do not keep stay out of the script. That is on purpose: a real page also calls analytics and advertising services, and a replay should not.

[extension/README.md](../extension/README.md) is the full reference: every panel control, what the script contains, and the rules for finding links.

## What it handles

- `fetch` and XHR calls to the origins you choose, in the order they happened.
- Ids passed from one call to the next in a URL path, a query parameter, a JSON body or a form field. UUIDs, numbers with 6 or more digits, opaque tokens, URNs (`urn:example:post:7012...`) and global ids (`gid://shop/Product/1234567`) are matched.
- GraphQL over `POST`, where every call goes to one path and the ids are in `variables`. The panel names the operation of each step.
- A page whose calls go through its service worker. Chrome reports such a call twice; it is one step.
- Tokens passed from one call to the next in a request header: a CSRF token one call returns and the next sends in `X-CSRF-Token`, an access token sent as `Authorization: Bearer ...`, or an API key one call creates and later calls send in `X-Api-Key`. The script takes the value from the earlier response when it runs.
- Secret headers (`Authorization`, `Cookie`, and `X-...` headers named like a token or key) whose value no recorded response returned. They are left out of the script and read from environment variables.
- Secrets in a query string, a JSON body, a form-encoded body or the text fields of a multipart body, found by name (`password`, `token`, `api_key`, `secret`...). A recorded sign-in gives a script that reads `PASSWORD` from the environment.
- Sign-in. When the recording holds the call that signs in, the script signs in itself: it keeps the cookies the server sets and sends them on the later steps, reads `PASSWORD` from the environment, and takes the address from `EMAIL` (optional; the recorded address is the default).
- The `Origin` header, which many sites check on a sign-in or a write. It follows the base URL of the page, which has a variable of its own when the API is on another address.
- More than one origin in one chain. A cookie set by one origin is never sent to another, and neither is a token. (The Playwright test follows Playwright's cookie rules, see below.)
- Values no earlier response returned. The panel marks them in red, so you know the replay would reuse an old record.

## What it doesn't handle yet

- A header value is linked only when a JSON response returned exactly that value, or that value after one scheme word (`Bearer ...`). A token returned in a response header, set by the page's own JavaScript, or built from several parts (`Basic` credentials, a signed request) is not: a secret header then becomes an environment variable, and any other header is sent as recorded.
- Secrets are found by the name of the field, not by its value. A secret under a plain name (`key`, `pin`), in a URL path, inside an uploaded file, or in a body that is neither JSON nor a form (XML, plain text) is not redacted. Check the script before sharing it.
- A login form that the browser submits itself, with a full page load, is not recorded: only `fetch` and XHR calls are. Its password never reaches the script, and the script cannot sign in that way.
- A call that finishes just as the page moves on can arrive from Chrome without its response body, or not at all. The panel says so next to a step without its body; it cannot know about a call it never got.
- Ids inside a longer text are not found: GraphQL variables sent as JSON in a query string (`GET /graphql?variables=...`) or in a form field, and ids written into the query text itself.
- A GraphQL server answers an error with status 200. The TypeScript and bash scripts go on, and stop at the first later step that needs a value the answer does not have. The Playwright test fails at the step itself, when fields that were recorded are gone.
- Form values have no type, so every non-empty form field with a secret-looking name becomes a variable, `max_tokens=5` included. A value typed at run time is sent as UTF-8, whatever charset the form was recorded with.
- A recording that starts after the sign-in, or whose sign-in Chrome never delivered (the page loaded a new page right after it), cannot sign in. The panel says so, and the script reads a live session cookie from `COOKIE`. With **Redact secrets** off that script contains the recorded session cookie.
- The cookie jar of the TypeScript and bash scripts is small. It keeps what recorded calls set, per origin, and follows `Path`, `Expires`, `Max-Age` and deletion. It does not send cookies the page had before the first recorded call or that the page's own JavaScript set (a CSRF cookie from the page load, an analytics cookie), it does not share a cookie between subdomains or ports (`Domain` is not read), and the TypeScript script misses a cookie set on a redirect. The Playwright test uses Playwright's own cookie store, which does follow `Domain` and redirects. Like a browser it shares cookies between the ports of one host. It does not have the cookies from before the recording or from the page's JavaScript either.
- The Playwright test checks the status of each step, the names and types of the fields in a JSON response, and that the values later steps send are there. It checks no other value: a room with the wrong name passes. The TypeScript and bash scripts check no fields. A replay that rightly gets another status than the recording (a 200 for a second `PUT` that first gave a 201) fails until you change the number in the test.
- With Playwright's tracing on, the trace holds every request and response of the test, with the password, the tokens and the cookies. Its HTML report can hold some too. See [what Playwright stores](../extension/README.md#what-playwright-stores).
- `BASE_URL` must be an origin the site trusts, written without a trailing slash, because `Origin` is sent as `BASE_URL`. A site may accept `http://localhost:3000` and refuse `http://127.0.0.1:3000`.
- A sign-in that is rate limited stops the script with the server's 429 answer. Wait and run it again.
- A Next.js Server Action, a Next.js page fetch (`?_rsc=...`) and any other call answered with `text/x-component` cannot be replayed: the action's id and the page key change with every build, and the bodies are in a format private to React. The panel shows such a step struck through with the reason, and the script leaves it out and says so. What the action did on the server (a rename, a new record) does not happen in a replay. When a later step needs a value that only such a step returned, the script stops before its first request and the panel says which step to remove. When such a step signed you in, the script needs `COOKIE`.
- An access token the script reads from `AUTHORIZATION` is not renewed. When the recorded one is a JWT that says when it expires, the script has that time in a comment, and a 401 or 403 says that the token expired and how to pass a new one. For any other token the script prints only the server's answer.
- `EMAIL` is a common shell variable. If yours is set, the script signs in with that address.
- Values typed by the user (names, titles) are replayed as recorded. A field that must be unique will fail on the second run.
- No support for file uploads (a multipart body is replayed as text, which breaks a binary file), WebSockets, or values that change on every run (nonces, timestamps).
- Response bodies that are not JSON are not searched.
- The browser test can press in the wrong row when the row holds no id that an answer returned. See [As a browser test](#as-a-browser-test). It was tried in Chromium only.
- Clicks inside an embedded frame, and the last click before the page goes to another address, are not recorded. The panel says so. [What else is missed](../extension/README.md#what-is-missed).
- A replay creates real data. Point `BASE_URL` at a sandbox.

## The demo site

`demo/` is a small Next.js site to record against. You sign in with an email and a password, the session is an HttpOnly cookie, and every asset and room belongs to the user who made it. You can also create an API key there and call the API with the key in place of the cookie. You create assets (clocks, IP streams, videos), create rooms, and add assets to rooms. Every action is a JSON API call and the server makes every id, so later calls must reuse ids from earlier ones. The one exception is renaming a room, which is a Server Action: it is there to show a step that cannot be replayed.

The [quick start](#quick-start-record-copy-run) sets it up and runs it. Settings, the API tables and the tests are in [demo/README.md](../demo/README.md).

If you start recording after signing in, the script cannot sign in. The panel shows a note, and the script asks for a live session cookie instead: copy the `Cookie` request header of an `/api/` request from the **Network** tab and pass it in `COOKIE`.

![The panel after a recording that started after the sign-in: a red note under the detected links says no sign-in call was recorded and the script will need COOKIE](../docs/panel-cookie-note.png)

## Repo layout

- `extension/`: the Chrome extension. `lib/` holds the pure logic (filtering, link detection, script writing); `panel.js` is the only code that calls `chrome.*`. Its tests are in `extension/test/`.
- `cli/`: the command line tool, which uses `extension/lib/` too. `package.json` in the root is there to build, test and pack it.
- `dist/`: what `npm run build` makes from these two: `dist/extension/` for Chrome and `dist/cli/` for the command line. It is not in git, so do not change files there.
- `test/`: the tests of the repo itself: its rules, the build and the git hook.
- `.githooks/`: the hook that [builds after a pull](#after-a-git-pull).
- `README.md` in the root: the page of the tool on npm. npm always takes the one in the root. This README is in `.github/`, where GitHub looks first.
- `demo/`: the Next.js demo site. It has its own dependencies and its own tests in `demo/tests/`.
- `docs/`: the screenshots above.

## Tests

Needs Node 22.18 or newer, and `npm ci` once for TypeScript. From the repo root, this checks the types, builds `dist/` and runs the tests of the extension and of the command line tool:

```sh
npm test
```

It fails when a test fails, and also when the tests cover less than 99% of the lines, 97% of the branches or 99% of the functions. To run one file, build first, because the tests of the tool start `dist/cli/qadaddy.js`:

```sh
npm run build && node --test cli/test/cli.test.js
```

New code is TypeScript. The project is being ported, and `test/repo.test.ts` has the list of the JavaScript files that are left: any other one fails the tests.

Some tests pack the tool with `npm pack`, install it in a temporary folder without the network, and check what is in the package. The tests that run a generated script need `bash`, `curl` and `jq`, and are skipped without them. One set starts the TypeScript script with the lowest Node version it names: it looks for Node 22.18.0 where nvm installs it (`nvm install 22.18.0`), or at `LOWEST_NODE_BIN`, and is skipped when it is not there.

GitHub runs the same tests on each pull request and on each push to `main`, on Node 22.18.0 and on Node 26 (`.github/workflows/test.yml`). The set for the lowest Node version runs in the first of the two.

The tests for `demo/` need an install of their own, next to the one in the root, and are run separately. They build `dist/` first. They include the end-to-end check: the scripts and the Playwright tests generated from a recording of the demo run against the built site.

```sh
npm ci && cd demo && npm install && npm test
```

## Publishing

`npm publish` makes the command line tool public: `dist/cli/`, `dist/extension/lib/`, `LICENSE`, `package.json` and the `README.md` in the root. It builds `dist/` first. The rest of this repo stays private. A version is permanent: its number can never be used again, and after 72 hours it is hard to take back.

npm shows the user name and the email address of the account that publishes. Use an account whose address may be public.

1. Start from a clean `main`:

   ```sh
   git switch main && git pull && npm ci && git status
   ```

2. Sign in. This opens the browser:

   ```sh
   npm login
   npm whoami
   ```

3. Try it. This runs the tests, lists the files and sends nothing. The list must have 45 files:

   ```sh
   npm publish --dry-run
   ```

4. Publish. The tests run again, and npm may ask for your second factor:

   ```sh
   npm publish
   ```

5. Check it in an empty folder. It must print `Usage: qadaddy generate ...`:

   ```sh
   cd "$(mktemp -d)" && npm init -y
   npm install -D qadaddy
   npx qadaddy --help
   ```

**A later version** has a new number, the same one in `package.json` and in `extension/manifest.json`. A test fails when they differ. Set the first with the command below and the second by hand, change the number in this README and in [extension/README.md](../extension/README.md), merge that, and do the steps above again:

```sh
npm version 0.2.0 --no-git-tag-version
```

Projects get it with `npm install -D qadaddy@latest`. If a version is broken, publish a fixed one and mark the old one: `npm deprecate qadaddy@0.2.0 "Use 0.2.1"`.

When a file is added to the package, its test fails until the file is in the list in `cli/test/cli.test.js`. Read the file first: it becomes public.

## Licence

[MIT](../LICENSE)

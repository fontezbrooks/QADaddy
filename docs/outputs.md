# What QADaddy writes

Choose one of the six above the script in the panel. [Mocks](#as-mocks-for-a-page-test), the [draft of an OpenAPI file](#as-a-draft-of-an-openapi-file) and the [collection for Postman and Bruno](#as-a-collection-for-postman-and-bruno) have buttons of their own, beside **Save**. The [steps in the README](../.github/README.md#use) lead there.

## As a script: TypeScript or bash

Needs Node 22.18 or newer (on Node 23: 23.6 or newer), and `curl` and `jq` for the bash script.

Save the script as `chain.mts` or `chain.sh` and run it with the password. The panel shows the command above the script. It signs in by itself and asks the site for the CSRF token of its new session:

```sh
QADADDY_PASSWORD='demo-password' bash chain.sh
QADADDY_PASSWORD='demo-password' node chain.mts
```

Above the script the panel names the call that signs in, and what each run does with it:

```text
Step 1 signs in: POST /api/auth/sign-in/email. Each run signs in again with the recorded user name and password.
```

That is the first call that sends a password and got an answer below 400. Without one, it is the call that set the cookie the later calls send (`Each run sends it again and uses the cookie it answers.`), or else the one whose token a later `Authorization` header sends (`... uses the token it answers.`). The refusal test signs in with the same call. When the site answers that call with 401 or 403, each output stops there and says why, without a value:

```text
The sign-in (step 1) was refused with 401. The recorded password may have changed: set QADADDY_PASSWORD, or record again.
```

The TypeScript and bash scripts, the Playwright test, the load test and the refusal test say it in these words, the browser test in the check of that call, and the collection for Postman and Bruno in the test of that request. A sign-in that sends no password ends with `Record again from the sign-in page.` instead. Another status, such as 400 or 429, is told as before.

Plain `node` runs the TypeScript script: no flag and nothing to install. Keep the `.mts` ending. Node then reads the file as a module in every folder, while a `.ts` file fails next to a `package.json` that says `"type": "commonjs"`. Do not use `npx ts-node`: it fetches TypeScript 7, which ts-node 10 does not work with, and fails before the script starts (`Cannot read properties of undefined (reading 'fileExists')`).

Run it again and you get a second clock and a second room with new ids.

The demo site trusts `http://localhost:3000` only, so leave `BASE_URL` alone or set it to exactly that. The production build (`npm run build`, then `npm start`) allows 3 sign-ins in 10 seconds; a fourth stops the script with a 429.

## As a Playwright test

Choose **Playwright test** to get the same chain as one `@playwright/test` test. It sends the requests with Playwright's own request context and opens no browser. Each request is a named step that checks the recorded status and that the answer still has the recorded fields, with the same types. An id or token that a later step needs is checked in the step that returns it:

```ts
const rooms4 = await test.step("4. POST /api/rooms", async () => {
  const response = await request
    .post(`${BASE_URL}/api/rooms`, {
      headers: {
        "Content-Type": "application/json",
        Origin: BASE_URL,
        "X-CSRF-Token": String(csrf2.data.csrfToken),
      },
      data: { name: "Boardroom" },
    })
    .catch(reasonOnly);
  expect(response.status(), await refusal(response)).toBe(201);
  const body = await response.json().catch(() => null);
  expect(body?.data?.id ?? "", "data.id, which step 5 sends").not.toBe("");
  expect(
    fieldChanges(
      [body],
      {
        data: {
          id: "string",
          name: "string",
          assetIds: [],
          createdAt: "string",
        },
      },
      ""
    ),
    "fields that changed since the recording"
  ).toEqual([]);
  return body;
});
```

Save it as `chain.spec.ts` in the test folder of a project that has `@playwright/test` 1.50 or newer, and run the command the panel shows. Without such a project, make one first:

```sh
mkdir chain-test && cd chain-test
npm init -y && npm install -D @playwright/test
# save the test here as chain.spec.ts
QADADDY_PASSWORD='demo-password' npx playwright test chain.spec.ts
```

When the site stops returning `assetIds`, the status is still 201, but the test fails at step 4 and says `data.assetIds is missing`. Values are never compared, so new ids and dates are fine. To leave a field out, type its path into **Fields not to check** above the test, for example `data.assetIds`. [All the rules](../extension/README.md#field-checks).

It clicks nothing and tests no page: it sends the API calls only. The [browser test](#as-a-browser-test) clicks. What the test checks and prints, and which settings of your project it follows, is in [extension/README.md](../extension/README.md#the-playwright-test).

## As a browser test

Record with **Record clicks** ticked, from the sign-in page, and choose **Browser test**. You get one `@playwright/test` test that opens a real browser, repeats your clicks and typing, and after each click checks the calls it made: the status, the fields, and the ids in the address.

```ts
await test.step('Click "Create asset"', async () => {
  const [response] = await answersTo(
    calls,
    [`POST ${BASE_URL}/api/assets`],
    async () => {
      await page
        .getByRole("button", { name: "Create asset", exact: true })
        .click();
    }
  );
  expect(response.status(), await refusal(response)).toBe(201);
  const body = await bodyOf(response);
  expect(
    fieldChanges(
      [body],
      {
        data: {
          id: "string",
          type: "string",
          name: "string",
          timezone: "string",
          createdAt: "string",
        },
      },
      ""
    ),
    "fields that changed since the recording"
  ).toEqual([]);
});
```

Copy it into the test folder of a Playwright project as `clicks.spec.ts`. It needs a browser:

```sh
npx playwright install chromium
npx playwright test clicks.spec.ts
```

It types the recorded password into the sign-in page. A `QADADDY_PASSWORD` that you set wins, for another account or a password that changed. A test made from a file that an older version saved with its secrets taken out asks for it, and the command above it names it.

When someone breaks `POST /api/rooms`, the test fails at `Click "Create room"` and says what was wrong with the call behind it.

![The panel with Browser test chosen, after a sign-in, a new clock and a new room on the demo site. Above the test stand the command that runs it, with no variable to set, and a line that says how a repeated row is found. In the test, QADADDY_PASSWORD has the recorded password as its default. The recorded token under Detected links is covered](panel-browser-test.png)

**What is missing for now:**

- **Rows without an id.** Every room on the demo has its own **Add** button. The test finds the right one by the id of the room, so the chain runs again and again. Where a row holds no id, the test takes the same number in the list and the report warns when the number of rows has changed.
- **Files saved before this version** hold clicks but not how to find the elements. For those the output is a comment that says so. Record again.

**How the pages look.** Tick **Compare pictures of the pages** under the output, and the test also compares a picture of each page with the one of its first run. That first run makes the pictures and fails. In a project of your own, Playwright puts them into `clicks.spec.ts-snapshots/`, next to the test. `qadaddy run --browser --visual` does the same from the command line. How to use it, what is covered and what a picture can hold: [How the pages look](command-line.md#how-the-pages-look).

**Accessibility.** Tick **Look for accessibility problems** under the output, and the test also looks for them on each page, with axe. Install it once with `npm install -D @axe-core/playwright`. It finds only a part of the problems, so a green test does not mean that the site is accessible. To write down problems that have to wait, run the test once with `QADADDY_ACCEPT_PROBLEMS=1`: they go into `clicks.spec.ts-accessibility.json`, next to the test. `qadaddy run --browser --accessibility` does the same from the command line: [Accessibility problems](command-line.md#accessibility-problems).

How elements are found, which calls are checked and what Playwright stores is in [extension/README.md](../extension/README.md#the-browser-test).

## As a refusal test

Choose **Refusal test** to check that the API refuses what it must refuse. You get one `@playwright/test` test. It sends the recorded calls, and next to them the same calls with one thing missing:

| What is wrong | What it looks for |
| --- | --- |
| No sign-in: no cookie, no token, no key | Anyone can read or change something |
| No CSRF token on a write, but signed in | Another website can make the browser of a signed-in user send the call |
| Another user, signed in with a second account, asks for a record that the run has just made | One user can read or change what belongs to another |

```sh
QADADDY_PASSWORD='demo-password' QADADDY_EMAIL_2='second@example.com' QADADDY_PASSWORD_2='...' npx playwright test refusals.spec.ts
```

**Use it on a test system only, with two accounts made for testing that share nothing.** A call that should be refused and is not does its work. Writes that name no record, such as one that saves a setting, are left out. A setting that has an id of its own can still be changed: in a recording it looks like a new record. On the demo site, make the second account on the sign-in page.

When a site lets another user change a room, the run fails and says:

```
Step 13, POST /api/rooms/*/assets, was NOT refused as another user.
It was sent by the second user, signed in with QADADDY_EMAIL_2, with the record of the first user from step 10, and the site answered 201. A refusal is 403 or 404.
If that is a mistake of the site, it is a security bug: one user can change what belongs to another user.
If this record is meant to be open to other users, or both accounts are in one team, add this to "Calls not to check" in the QADaddy panel and save the recording again:
  other user: POST /api/rooms/*/assets
```

Without a second account the other two kinds run, and the report has a skipped test that names the missing variables.

The panel says how many of the recorded calls are tested, how many are the same as a tested one, and which are left out and why. It also says when the recording holds no sign-in, and what that means.

![The panel with Refusal test chosen: boxes for the statuses that count as a refusal and for the calls not to check, a line that says how many calls are sent of each kind, and the command with a place for both accounts](panel-refusals.png)

Which calls are tested and what counts as refused is in [extension/README.md](../extension/README.md#the-refusal-test).

## As a load test

Choose **Load test (k6)** to see what the site does when many users work at the same time. Each user repeats the recorded chain again and again: it signs in, makes its own clock and room, and adds one to the other.

**Use it on a test system only.** It makes many real records and can bring a site down. Mark the `DELETE` calls with [Use as clean-up](../extension/README.md#clean-up-after-a-run), and each round deletes what it made.

The script runs with [k6](https://grafana.com/docs/k6/latest/set-up/install-k6/) 2.0 or newer, a free tool of Grafana. QADaddy does not bring it along and does not start it. On a Mac, `brew install k6` gets it. Save the script as `load.ts` and start it:

```sh
QADADDY_PASSWORD='demo-password' k6 run load.ts
```

That is 5 users for 30 seconds. You change it when you start it, not in the script:

```sh
QADADDY_LOAD_USERS=50 QADADDY_LOAD_TIME=2m QADADDY_PASSWORD='demo-password' k6 run load.ts
```

| Variable | What it sets | Without it |
| --- | --- | --- |
| `QADADDY_LOAD_USERS` | How many users work at the same time | `5` |
| `QADADDY_LOAD_TIME` | How long they start new rounds, such as `45s` or `2m` | `30s` |
| `QADADDY_LOAD_LIMIT` | The time in which 99% of the calls need their answer, such as `500ms` | `3s` |
| `QADADDY_LOAD_HOST` | The host you allow the test to go to, see below | this computer only |

Use these and not the options `--vus` and `--duration` of k6. Those replace the plan in the script, and with it the time that the last rounds get for their clean-up.

**It fails** with exit code 99 when fewer than 99% of the calls are faster than the limit, when more than 1% of the checks fail, or when no round passes. A step passes with a status from 200 to 299, or with the recorded one, when its answer has what later steps send. A step that fails ends its round, after the clean-up. It is named, for example `Step 08. GET /api/rooms/…: got 404.`, and the other rounds go on. k6 shows the times for each step under its method and path.

**It asks before it goes to another computer.** When the address is not `localhost`, `127.0.0.1` or `::1`, it sends nothing until you name the host. Two hosts stand with a comma between them:

```sh
BASE_URL='https://test.example.com' QADADDY_LOAD_HOST=test.example.com QADADDY_PASSWORD='...' k6 run load.ts
```

**All users sign in with the same account.** A site that limits sign-ins can answer 429, and the round then ends at step 1. The production build of the demo site allows 3 sign-ins in 10 seconds. `AUTH_RATE_LIMIT=off` in front of `npm start` turns that off there.

**What stays behind:**

- Without clean-up, everything that the rounds made. The top of the script says how many records that is for each round.
- With clean-up, nothing after a normal end: k6 waits for the last rounds. After **Ctrl-C** it stops at once, so each user can leave the records of one round. The same happens when a last round needs longer than 30 seconds for each of its calls.
- A record whose create got no answer, and one that the site refuses to delete. The test names the second kind and fails.

k6 sends [usage statistics](https://grafana.com/docs/k6/latest/set-up/usage-collection/) to Grafana when it runs. `K6_NO_USAGE_REPORT=true` in front of the command stops that.

How a round works is in [extension/README.md](../extension/README.md#the-load-test).

## As mocks for a page test

Click **Stop recording**, then **Export mocks**. Chrome downloads `localhost-3000.mocks.har`, a file with the recorded answers. Playwright's [`routeFromHAR()`](https://playwright.dev/docs/mock#mocking-with-har-files) gives them to the page in place of the real API, so a test of the room list sees the same rooms every time. From the command line it is:

```sh
mkdir -p mocks
npx qadaddy generate recordings/rooms.har.json --format mocks > mocks/rooms.mocks.har
```

Then write the test of the page yourself:

```ts
import { expect, test } from "@playwright/test";

test("the page shows the recorded rooms", async ({ page }) => {
  const missing: string[] = [];
  page.on("requestfailed", (request) => {
    if (request.url().includes("/api/")) {
      missing.push(`${request.method()} ${request.url()}`);
    }
  });
  await page.routeFromHAR("mocks/rooms.mocks.har", {
    url: "**/api/**",
    notFound: "abort",
  });

  await page.goto("http://localhost:3000/");

  await expect(page.getByRole("heading", { name: "Boardroom" })).toBeVisible();
  expect(missing).toEqual([]);
});
```

- **`url` says which calls the file answers.** Choose a pattern that fits your API and not the page itself: the page, its scripts and its pictures still come from your site. When the site asks for a sign-in before it gives the page, sign in first, for example with Playwright's [`storageState`](https://playwright.dev/docs/auth).
- **`notFound: "abort"` makes a missing call fail,** and the last line then names it. Do not use `"fallback"`: it sends a missing call to the real API, and nobody notices.
- **Use the address of the recording.** The file answers a call only when its whole address is the same, with the host and the order of the query.
- **When the site has a Service Worker,** add `test.use({ serviceWorkers: "block" })`. Playwright does not see the calls that one makes.

**What it cannot do:**

- The answers are as old as the recording. A test with mocks does not test the API: when the API changes, the test stays green. Record again, and keep an [API test](#as-a-playwright-test) beside it.
- A `POST` gets an answer only when its body is exactly the same. So mocks fit pages that read data better than pages that create it. For `PUT`, `PATCH` and `DELETE` Playwright does not look at the body.
- The same call always gets the same answer, the newest one. After a recorded **Create room** the list has the new room from the start. To get an earlier answer, take the later calls out of the list with `×` first.
- No answer sets a cookie, and of the headers only `Content-Type` is there.
- **Names, email addresses and all else that the API answered stay in the file.** Record with a test account, and look through the file before you commit it. The secrets that QADaddy finds are never in it.

A call that cannot be answered is not in the file. The panel names it under the buttons and the command names it on stderr, each with the reason: a sign-in, because its password is not in the file, a picture, or an answer that Chrome did not deliver. [All the rules](../extension/README.md#the-mocks).

## As a draft of an OpenAPI file

Click **Stop recording**, then **Export OpenAPI**. Chrome downloads `localhost-3000.openapi.json`, a first description of the API in OpenAPI 3.1: the addresses, what each call sends and answers, and the statuses that came. The command line makes one file from several recordings, and their order does not matter:

```sh
npx qadaddy generate recordings/*.har.json --format openapi > rooms.openapi.json
```

**When another tool is enough:** if you need only the draft, the free [`mitmproxy2swagger`](https://github.com/alufers/mitmproxy2swagger) makes one from a HAR file too. This one has the **links** as well: which value of which answer goes into which later call.

```json
"links": {
  "getApiRoomsByRoomIdInvitesByInviteId": {
    "operationId": "getApiRoomsByRoomIdInvitesByInviteId",
    "parameters": {
      "path.inviteId": "$response.body#/data/id",
      "path.roomId": "$request.path.roomId"
    }
  }
}
```

[Schemathesis](https://schemathesis.readthedocs.io/) follows them when it tests the API, so it asks for records that are there. It finds links by itself too when the names fit, such as `id` and `roomId`. The recorded ones help where no name says it: on the demo site no write got through without them, because no name leads from the answer with the CSRF token to the header that needs it.

```sh
schemathesis run rooms.openapi.json --url http://localhost:3000 --phases stateful -H "Cookie: $MY_TEST_COOKIE"
```

**Use a test system only.** Schemathesis sends hundreds of calls, also each recorded `DELETE`. Many of its first findings say only that the draft does not have a status yet, such as a 400.

**What is in the file, and what is not:**

- **No recorded value:** no example, no id, no token, no header value and no text of an answer. Only their kinds, such as `string`.
- **Names are in it:** the addresses of the servers, the fixed parts of the paths, and the names of fields, query parameters, headers and cookies. Read them before you share the file.
- **A part of a path that is a value becomes a parameter:** `/api/rooms/3f2a…` is `/api/rooms/{roomId}`. A part stays only when it is made of ordinary words, when it is the name of a program file at the end of the path (`/search.php`), or when the recording shows that it is fixed. When in doubt it becomes a parameter, and the panel and the command name its place. Correct those by hand. More recordings of the same API leave fewer doubts.
- **An id that is an ordinary word can stay,** such as `grace` in `/users/grace`, when no answer names a record like that. Look for such names.
- **A field is required** when it was there every time. One recording does not prove that it always is.
- **Sign-in:** a call is marked as open only when it worked without a sign-in, and as closed only when it was refused without one and worked with it. For the others the description of the call says what was seen.
- **Not in it, and named with the reason:** GraphQL, the Server Actions of Next.js, and a call that got no answer. An id that a later call sends inside its body is named too: OpenAPI has no link for a field of a body.

[All the rules](../extension/README.md#the-openapi-draft).

## As a collection for Postman and Bruno

Click **Stop recording**, then **Export Postman**. Chrome downloads `localhost-3000.postman_collection.json`, one file that both tools import. On the command line:

```sh
npx qadaddy generate recordings/rooms.har.json --format postman > rooms.postman_collection.json
```

It has the calls of the [TypeScript script](#as-a-script-typescript-or-bash) in the same order. The id in each answer is saved to a variable, and the next request uses it: `POST /api/rooms` saves `rooms10_data_id`, and a later request goes to `{{BASE_URL}}/api/rooms/{{rooms10_data_id}}/assets`.

**In Postman:**

1. Choose **Import** and the file.
2. Its **Variables** hold the recorded password, session cookie and tokens, as the scripts do, so they need no typing. Change one to use another account; a variable of an environment wins over it too. To send the collection to another server, change `BASE_URL`. A recorded value with two braces in a row, or a brace at its start or end, is left out and named, and needs its value from you. A file that an older version saved with its secrets taken out gives empty variables: give each one that begins with `QADADDY_` its value. Postman keeps a value on your computer until you share it, so do not choose **Share** for a collection that holds a password.
3. Choose **Run** on the collection. Run all requests from the first one on, not a single one: a request without its id is not sent and says so.
4. When a second run fails because the first one left you signed in, open **Cookies** and add the domain to the allowlist. The collection may then delete the old cookies itself.

**In Bruno:**

1. Choose **Import collection** and the file. Bruno turns the scripts into its own.
2. The settings of the collection, under **Vars**, hold the same values. Bruno writes them into the files of the collection, so do not put those files into git. To use other values, make an environment with a secret variable of the same name.
3. Choose **Run** on the collection. When Bruno asks for a mode, **Safe Mode** is enough.

**In a terminal,** with the recorded values, and no other file:

```sh
npx newman run rooms.postman_collection.json
```

Or with another password, which wins over the recorded one:

```sh
npx newman run rooms.postman_collection.json --env-var "QADADDY_PASSWORD=$QADADDY_PASSWORD"
```

**When the sign-in is refused** with 401 or 403, that request fails with `The sign-in (step 1) was refused with 401. The recorded password may have changed: set QADADDY_PASSWORD, or record again.`, and nothing after it is sent. The step that signs in is the one that the panel names.

**What it checks:** the recorded status of each answer, and each value that a later request sends. When one is missing, that request fails with the name of the field, and nothing after it is sent. It does not check the other fields. Use the [Playwright test](#as-a-playwright-test) for that.

**When the TypeScript script or a test is the better choice:** for a run on every push, for a check of the fields, for two sites on one host, and when nobody on the team uses Postman or Bruno.

**Before you share the file:** do not. It holds the recorded password, cookies and tokens, as the scripts do, and the panel says so when it exports it. Everything else that was sent is in it too: names, email addresses, texts, ids and the address of the site. A signed-in Postman also uploads what you import to its own servers. Record with a test account, and read the file first.

**What it cannot do** is in [docs/limits.md](limits.md). [All the rules](../extension/README.md#the-collection).

## See which click made which call

**Record clicks** is ticked when you open the panel. While you record, the list then also shows what you did on the page: the clicks, the texts you typed, the choices in a list and the ticks. Under each stand the calls it made. So you see at once that **Create room** sent `POST /api/rooms` and then loaded both lists again.

![The panel after recording on the demo site with Record clicks on. Under Click "Sign in" stand the sign-in call and the page's first calls, under Click "Create asset" the token call and POST /api/assets, under Click "Create room" the call POST /api/rooms. The password is shown as "the value of QADADDY_PASSWORD"](panel-clicks.png)

- **Only the [browser test](#as-a-browser-test) is written from them.** The TypeScript, bash and Playwright outputs are the same with the box on or off, until you tick a [typed value](../extension/README.md#unique-test-data): the clicks tell which values you typed.
- **A password is never read.** The list says `Type the value of QADADDY_PASSWORD in "Password"`, in the list, in a saved file and in each script.
- **Other texts you type are kept** as you typed them, in the list and in a saved file. Record with a test account.
- `×` takes an action out of the list. It does not change the requests.
- Untick the box before you start, and QADaddy does not touch the page.

What is noted and what is missed is in [extension/README.md](../extension/README.md#recorded-clicks).

## Save it for later

Closing DevTools loses a recording. To keep it:

1. Record with a **test account**. A saved file holds names, email addresses and everything else the API answered.
2. Click **Stop recording**, then **Save**. Chrome downloads `localhost-3000.har.json`, named after the address of the first request.
3. Read the line under the buttons. It says how many secrets were removed. On the demo site there are four: the password, the session cookie, the token in the sign-in answer and the CSRF token.
4. Later, open the **QADaddy** tab on any page, click **Open** and choose the file. The requests, the clicks, the links you unticked, the typed values you ticked, the calls you marked as clean-up and the origins are back, and the scripts are the same as before.

The file holds the requests in the list. One you removed with `×`, or one that **Origins to keep** hides, is not in it.

A secret is found by its name, so one under a name QADaddy does not know (`pin` in something you typed, or a token in the path of a link) stays in the file. So does one that the site sends back in another encoding, such as base64. Look through the file before you share it. [What is removed and what stays](../extension/README.md#saved-recordings) has the whole list.

The file is a HAR, the usual format for recorded browser traffic, so Chrome's Network tab can import it. The other way round works too: **Open** takes a HAR that the Network tab exported. Nothing is removed from such a file until you save it.

## On your own site

Many sites have their page on one address and their API on another, for example `https://app.example.com` and `https://member-api.example.com`. **Origins to keep** starts with the address of the page, so the panel first hides the calls to the API. It says how many it hides and to which addresses. Click **Keep** next to the address of the API and its calls appear at once, without recording again.

![The panel after a recording on a page whose API is on another address: no requests kept, 6 hidden requests to the API's address and 1 to a statistics address, each with a Keep button](panel-hidden.png)

Addresses you do not keep stay out of the script. That is on purpose: a real page also calls analytics and advertising services, and a replay should not.

# What QADaddy writes

Choose one of the five above the script in the panel. The [steps in the README](../.github/README.md#use) lead there.

## As a script: TypeScript or bash

Needs Node 22.18 or newer (on Node 23: 23.6 or newer), and `curl` and `jq` for the bash script.

Save the script as `chain.mts` or `chain.sh` and run it with the password. The panel shows the command above the script. It signs in by itself and asks the site for the CSRF token of its new session:

```sh
QADADDY_PASSWORD='demo-password' bash chain.sh
QADADDY_PASSWORD='demo-password' node chain.mts
```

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
QADADDY_PASSWORD='demo-password' npx playwright test clicks.spec.ts
```

When someone breaks `POST /api/rooms`, the test fails at `Click "Create room"` and says what was wrong with the call behind it.

![The panel with Browser test chosen, after a sign-in, a new clock and a new room on the demo site. Above the test stand the command that runs it, with a place for QADADDY_PASSWORD, and a line that says how a repeated row is found](panel-browser-test.png)

**What is missing for now:**

- **Rows without an id.** Every room on the demo has its own **Add** button. The test finds the right one by the id of the room, so the chain runs again and again. Where a row holds no id, the test takes the same number in the list and the report warns when the number of rows has changed.
- **Files saved before this version** hold clicks but not how to find the elements. For those the output is a comment that says so. Record again.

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

## See which click made which call

**Record clicks** is ticked when you open the panel. While you record, the list then also shows what you did on the page: the clicks, the texts you typed, the choices in a list and the ticks. Under each stand the calls it made. So you see at once that **Create room** sent `POST /api/rooms` and then loaded both lists again.

![The panel after recording on the demo site with Record clicks on. Under Click "Sign in" stand the sign-in call and the page's first calls, under Click "Create asset" the token call and POST /api/assets, under Click "Create room" the call POST /api/rooms. The password is shown as "the value of QADADDY_PASSWORD"](panel-clicks.png)

- **Only the [browser test](#as-a-browser-test) is written from them.** The TypeScript, bash and Playwright outputs are the same with the box on or off, until you tick a [typed value](../extension/README.md#unique-test-data): the clicks tell which values you typed.
- **A password is never read.** The list says `Type the value of QADADDY_PASSWORD in "Password"`, with **Redact secrets** on or off.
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

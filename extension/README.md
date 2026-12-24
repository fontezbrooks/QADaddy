# QADaddy (Chrome extension)

Records the API calls a page makes while you use it, then writes a script that replays the whole chain: TypeScript, bash, or a Playwright test. It also records your clicks, and writes a browser test that repeats them. The script passes ids from earlier responses to later requests instead of hard-coding them, so it works on a second run.

Example: on the demo site, create a clock, create a room, add the clock to the room. The generated script creates a new clock and a new room each time and puts that clock in that room.

Version 0.4.0. It is a DevTools panel, so DevTools must be open while you record.

## Load it in Chrome

1. Build it: run `npm ci && npm run build` in the root of the repo. This makes the folder `dist/extension/`.
2. Open `chrome://extensions`.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and choose the folder `dist/extension/` of the repo, not this one.
5. If DevTools is already open on a tab, close and reopen it. The panel is added when DevTools opens.

Needs Chrome 110 or newer, and Node 22.18 or newer to build it. The extension asks for no permissions. After each `git pull` it has to be built again, which [a git hook can do](../.github/README.md#updating).

## Use it on the demo site

1. Set up and start the demo site as the [root README](../.github/README.md#use) says, then open http://localhost:3000. You get the sign-in page. Do not sign in yet.
2. Open DevTools (F12, or Cmd+Option+I on a Mac) and choose the **QADaddy** tab. It may be behind the `»` menu.
3. Check **Origins to keep**. It is filled in with the page's origin, `http://localhost:3000`.
4. Optional: enter a number of seconds in **Stop after** to stop automatically.
5. Click **Start recording**. Recording has to start on the sign-in page, so that the sign-in is the first call of the chain.
6. In the page: sign in as `demo@example.com` with the password `demo-password`, add a clock, add a room, then add the clock to the room.
7. Click **Stop recording** (or wait for the timer).
8. Read **Detected links**. You should see five:
   - `step N URL path ← step M response .data.id` (the room id)
   - `step N body .assetId ← step K response .data.id` (the clock id)
   - `step N header "X-CSRF-Token" ← step J response .data.csrfToken`, once for each of the three writes
9. Choose **TypeScript**, **bash** or **Playwright test**, click **Copy**, and save the script as `chain.mts`, `chain.sh` or, in the test folder of a Playwright project, `chain.spec.ts`. For the other three see [The browser test](#the-browser-test), [The refusal test](#the-refusal-test) and [The load test](#the-load-test).
10. Run it with the command shown above the script. The script signs in by itself with the recorded password, which a `QADADDY_PASSWORD` that you set replaces, and takes the CSRF token from its own `GET /api/csrf` call:

```sh
bash chain.sh
node chain.mts
npx playwright test chain.spec.ts
```

`node` needs to be 22.18 or newer (on Node 23: 23.6 or newer). `npx ts-node` does not work: it fails with TypeScript 7. The Playwright test needs `@playwright/test` 1.50 or newer in the project, and no browser.

Run it again: you get a second clock and a second room with new ids.

## The panel

| Control | What it does |
| --- | --- |
| Origins to keep | Comma separated origins, for example `https://api.example.com, https://example.com`. Only calls to these are kept: fetch/XHR, and a sign-in form that reloads the page, with the page load before it. Empty keeps every origin. `https://` may be left out. It starts with the address of the page. You can change it after recording. |
| Hidden requests, **Keep** | Recorded calls to an address that is not in **Origins to keep**, counted per address. They are not in the script. **Keep** adds the address, and its calls appear at once. |
| Stop after | Optional timer in seconds. Empty means record until you click Stop. |
| Record clicks | On by default. While you record, the list also shows what you do on the page. See [Recorded clicks](#recorded-clicks). It cannot be changed while recording. With it off, the page is not touched. |
| Start / Stop recording | Start clears the previous recording. It also keeps the calls the open page made before you clicked it, since the page last loaded, such as those it makes while it loads. Chrome has them only when DevTools was open while the page loaded: otherwise use **Reload and record**. |
| Reload and record | Starts a recording, then reloads the page, so that the calls it makes while it loads are recorded from the first one, also when DevTools was opened after the page had loaded. Off while recording. |
| Save | Downloads the requests in the list as a HAR file, with their secrets, so that a script made from it later still runs: do not share it. Off while recording, when the list is empty, and after Stop until the last click has arrived, which takes a moment when a page is loading. See [Saved recordings](#saved-recordings). |
| Export mocks | Downloads the answers of the requests in the list, for a Playwright test of a page. Never with the secrets it finds. Off while recording and when the list has no request. See [The mocks](#the-mocks). |
| Export OpenAPI | Downloads a first description of the API from the requests in the list, without any recorded value. Off while recording and when the list has no request. See [The OpenAPI draft](#the-openapi-draft). |
| Export Postman | Downloads the requests in the list as a collection that Postman and Bruno import. Its variables hold the recorded secrets, as the scripts do, and the panel says not to share it. Off while recording and when the list has no request. See [The collection](#the-collection). |
| Open | Loads a saved recording, or a HAR of another tool, in place of what is in the panel. Off while recording. |
| `×` next to a request | Leaves that request out of the script, for example the page's list refreshes. |
| "Chrome did not deliver its response body" | The page moved on right after the call, so Chrome dropped the answer. The call is replayed, but no later step can take a value from it. |
| Detected links | Each ticked link replaces a recorded value with the value from an earlier response. Untick a link that is wrong and that value stays as recorded. |
| Typed values | Text that you typed and that a call sends in its body, each with a tick box. Off until you tick it. A ticked value gets an ending that is new in each run, so a name that must be unique works again. See [Unique test data](#unique-test-data). |
| Use as clean-up | On each recorded `DELETE`. Off until you tick it. The script then sends the call after the last step, also when a step failed. When that is not safe, the box is off and the reason stands next to it. See [Clean-up after a run](#clean-up-after-a-run). |
| A request struck through | A step the script cannot replay: a Next.js Server Action, a Next.js page fetch (`?_rsc=...`) or another call answered with `text/x-component`. The reason is written next to it, and the script leaves it out. It keeps its number, so the numbers in the panel and in the script agree. |
| "Cannot be replayed" (red) | A step that is sent needs a value that only a left-out step returned. The script stops before its first request. Remove the step that needs the value to get a script that runs the rest. |
| "Stays hard-coded" (red) | An id-like value in a request that no earlier recorded response returned. The record was probably created before you pressed Start. Record its creation too, or the replay will reuse the old record. |
| TypeScript, bash, Playwright test, Browser test, Refusal test, Load test (k6) | What to write. TypeScript is the default. You can change it after recording. |
| Fields not to check | Shown for the Playwright test and the browser test. Paths of response fields that the test does not check, separated by commas, as a failure prints them: `data.image, data[].url`. See [Field checks](#field-checks). |
| Statuses that count as a refusal, Calls not to check | Shown for the refusal test. See [The refusal test](#the-refusal-test). |
| The line above the script | The name to save the script as, what it needs, and the command that runs it, with a place for each variable that must be set. |
| "Step 1 signs in: ..." | The call that signs in, and what each run does with it. It is the first kept call that sends a password and got an answer below 400; without one, the call that set the cookie later calls send; else the one whose token a later `Authorization` header sends. The refusal test signs in with the same call. Without any, the note above the script says that the script sends the cookie the browser had, and that it runs out. |

## Recorded clicks

While **Record clicks** is on, the list shows your actions, and under each the calls that came after it and before the next one. The requests keep their numbers, so they agree with the script. [The browser test](#the-browser-test) is written from the actions. The other outputs do not use them, but they tell which [values you typed](#unique-test-data).

| In the list | When |
| --- | --- |
| `Open http://localhost:3000/sign-in` | The page where recording started, and each later page that no click of yours loaded: an address you typed, a reload, the Back button |
| `Click "Create room"` | A click, or Enter in a form: the browser then clicks the button of the form. Also a press on a list, an option or a tab that acts before the button is up. The name is the one a person sees or a screen reader says |
| `Type "Lobby clock" in "Name"` | A text, once, with its final value, when you leave the field |
| `Type the value of QADADDY_PASSWORD in "Password"` | A password field, and any text that a request sends as a secret. `QADADDY_EMAIL` stands for the address of a sign-in |
| `Choose "Video" in "Type"`, `Tick "..."`, `Untick "..."` | A list, a checkbox or a radio button |
| `Not recorded: what you did in the embedded frame "..."` (red) | You used a frame (iframe) in the page. Its inside is not seen |

**Which calls stand under an action** goes by time only. A call that the page makes on a timer can land under a click that has nothing to do with it. Remove it with `×`.

**Passwords.** The value of a password field is never read. That goes for an `<input type="password">`, for one that a "show" button turned into a text field, and for a field whose name, id or `autocomplete` says that it is a password. Any other text is read. When a request sends it as a secret, or the field has a name like `apiToken`, the list and the file show the name of its variable in its place. The file has that name without `QADADDY_`, so that an older QADaddy can read it too.

**How it works.** The panel runs one small piece of code in the page every 100 ms. It puts the recorder in when it is not there and fetches what is new. It needs no permission. Stop removes it. When DevTools is closed while recording, it removes itself at the next click after 90 seconds.

### What is missed

- A click in the first tenth of a second of a new page.
- The last click before the page goes to **another address**. The new page then has a note. Go back to the first address while you still record, and the click is added at its right place. Between pages of one address nothing is lost.
- What is inside a closed shadow root, a part of the page that its maker has hidden. The click is noted on the element around it, with a note when that is an element such as `<my-menu>`.
- Enter in a field without a button, as in many chats. The text is noted, the key is not. Text in an editor that is not a form field is not noted at all.
- A list that is built by the page, when you choose in it **with the keyboard**. With the mouse it is noted.
- A press beside everything, for example to close a menu.
- Hover, drag, right click, keyboard shortcuts, scrolling, file uploads, and other tabs.

While a page loads, the events the panel has not fetched yet are in the page's `sessionStorage`, also a text you just typed, never a password. The next page of that address clears it. When you left for another address and do not come back, it stays there until you close the tab.

## What the script contains

This is for the three outputs that send the calls themselves. Where the Playwright test differs, [its own section](#the-playwright-test) says how. The browser test leaves the calls to the page: [see there](#the-browser-test). The load test sends the same calls as the TypeScript script, and [its section](#the-load-test) says what is different.

- **Variables at the top.** `BASE_URL` (plus `BASE_URL_2`... when more than one origin was recorded, and for the page when its API is on another address) and one variable per secret header: `QADADDY_AUTHORIZATION`, `QADADDY_COOKIE`, `QADADDY_APIKEY`... (see [Request headers](#request-headers)). When two addresses were sent different values, each has its own: `QADADDY_AUTHORIZATION_2` is for `BASE_URL_2`. Each can be overridden with an environment variable of the same name. Every variable whose value goes to the site begins with `QADADDY_`, so that a script never sends something else your computer has set, such as a `GITHUB_TOKEN`. Scripts and tests you already have keep working as they are, with the old names without `QADADDY_`. A script you make new, a `qadaddy run` and the secrets of a workflow need the new names: put `QADADDY_` in front of each name you set today, but not of `BASE_URL`. A header that is linked to an earlier response gets no variable.
- **Secrets in a query string, a JSON body or a form.** A query parameter, a JSON body field, or a field of a form-encoded (`application/x-www-form-urlencoded`) or multipart body whose name contains `password`, `passwd`, `passphrase`, `passcode`, `pwd`, `secret`, `token`, `credential`, `api_key`, `access_key` or `private_key` (any case, `apiKey` too) becomes a variable named after it, with `QADADDY_` in front: `password` gives `QADADDY_PASSWORD`, `newPassword` gives `QADADDY_NEW_PASSWORD`, `{ "tokens": { "access": ... } }` gives `QADADDY_TOKENS_ACCESS`, the form field `user[password]` gives `QADADDY_PASSWORD`. Two different values under one name give `QADADDY_PASSWORD` and `QADADDY_PASSWORD_2`. A linked value is never treated as a secret, and only non-empty strings are, so `max_tokens: 1024` stays as recorded in JSON (a form has no numbers, so there `max_tokens=5` becomes a variable). In a form-encoded body the value you supply is percent-encoded for you; in a multipart body it is sent as typed. Uploaded files are not searched. The match is on the name alone: a secret under a plain name such as `key` or `pin` is not caught.
- **Sign-in and cookies.** When a recorded response set a cookie, the script keeps a cookie jar and no `QADADDY_COOKIE` variable: bash gives `curl` one file per origin in a private temporary folder that is deleted when the script ends, also after an error; TypeScript keeps the cookies in memory. A cookie goes back only to the origin that set it, and `Path`, `Expires`, `Max-Age` and deletion are followed. When cookies were sent that no recorded response set first, the session is older than the recording: the script then has `QADADDY_COOKIE` (`QADADDY_COOKIE_2`... for a second origin) and sends it on every step to that origin, and the panel shows a note. QADaddy does not guess whether such a cookie is a sign-in, such as one from an earlier sign-in, from a sign-in form or link that it does not replay, or a `PHPSESSID` that the site hands every visitor: its value is the Cookie header that the browser sent, and nobody copies it by hand. In a script made in the panel or by the command line it is the default value, and a variable of the environment comes first. A script made from a file that an older version saved with its secrets taken out reads it from the environment. The script uses that session as long as the site keeps it.
- **A sign-in form that reloads the page.** Such a form is a step when it sends a password, see [docs/limits.md](../docs/limits.md). Every output sends it form-encoded as it was recorded, and takes its redirect for its answer: it does not follow it, keeps the cookie of that answer, and goes on with the next call. When the form sent a hidden field of the page before it, such as a CSRF token, that page load is a step too, and each run reads the field anew from its `<input>` tags, in the form with the address the form posted to, else the one with the names of the fields it sent, else the one at its recorded place. The browser test leaves both to the browser and checks their status, see [which calls are checked](#the-browser-test). A refused sign-in gives the message below.
- **A refused sign-in.** When the site answers the call that signs in with 401 or 403, the script stops there and says why, with no value: `The sign-in (step 1) was refused with 401. The recorded password may have changed: set QADADDY_PASSWORD, or record again.` For a sign-in that sends no password the message ends `Record again from the sign-in page.` The Playwright test, the refusal test, the load test and the browser test say the same in the check of that call, and the collection in the test of that request. Another status is told as before.
- **`QADADDY_EMAIL`.** In the body of a step that sends a password (JSON or form), a field named `email` becomes the variable `QADADDY_EMAIL`. It is optional: the recorded address is its default, also in a script that the command line writes.
- **Headers.** Every header that the page added is sent, and those that a browser adds by itself are not. See [Request headers](#request-headers).
- **What is not printed.** The response to a step that sends a password, and the first response to set a cookie, can hold a session token. In a script made from a file that an older version saved with its secrets taken out, a response that holds the value of a linked secret header (a CSRF token, an access token) is left out too. `runChain()` still returns them, but neither script prints them.
- **Left out.** A step is not replayable when its request has a `Next-Action` header (a Next.js Server Action), when it is a Next.js page fetch (`?_rsc=...`), or when its response is `text/x-component`. The script sends nothing for it: no request, no variable for a secret in it, no cookie it set. In its place is a comment with its number, method, path and the reason, for example `// 13. Left out: POST / (Next.js Server Action: ...)`, and both scripts print the same line to stderr when they reach it. Query values are not shown in that line. What the step did on the server does not happen in a replay.
- **A chain that cannot be replayed.** When a step that is sent holds a value that only the response of a left-out step returned, and that no request had sent before, a replay has no way to get it. The script then starts with `This chain cannot be replayed as recorded`, names both steps and stops before it sends anything: bash with exit code 1, TypeScript with a thrown error. A value the script reads from an environment variable does not stop it.
- **Errors.** Both scripts stop at the first request that returns an HTTP error and print the response.
- **A token that expires.** When the recorded value of a secret header is a JWT with an expiry (`exp`), that time is in a comment beside its variable. On a 401 or 403 the script looks at the token it sent: when that has expired, the error says when, and gives the command to pass a new one. The token is never part of that message.
- **TypeScript.** Runs with plain `node`, 22.18 or newer (on Node 23: 23.6 or newer), saved as `.mts`. Exports `async function runChain()`, which uses `fetch` and returns every response. The last lines run it and print the result; delete them to import `runChain` from other code.
- **bash.** Needs `curl` 7.76 or newer and `jq`. It prints each step to stderr and the last response to stdout.

### Request headers

A recording holds the headers that the page added to a call next to those that the browser added, and does not say which is which. A script sends all but the ones that a browser adds by itself, each under its recorded name and in its recorded place.

| Header | What a script does |
| --- | --- |
| One whose value an earlier answer gave, such as a CSRF token | Sends the value that the answer gives in this run, after its scheme word if it had one (`Bearer`) |
| `Authorization` and `Cookie` | Reads it from a variable. Cookies that a recorded answer set need none |
| `Content-Type`, and `Accept` unless it is `*/*` | Sends it as it was recorded |
| `Origin` | Sends the `BASE_URL` it was recorded for |
| Any other one that is a secret: `apikey`, `X-Api-Key`, `X-Session-Id`, `X-Signature`... | Reads it from a variable: `QADADDY_APIKEY`, `QADADDY_X_API_KEY`, `QADADDY_X_SESSION_ID`, `QADADDY_X_SIGNATURE` |
| `Idempotency-Key`, `X-Idempotency-Key` | Sends a new UUID in each run. To the recorded key a site gives the recorded answer again, or it refuses the call. Two calls that were recorded with one key get one |
| `DPoP` | Leaves it out: it is signed for one call at one moment, and only the page has the key for it. A site that asks for it refuses the call |
| `If-Match`, `If-Unmodified-Since`, `If-Range` | Leaves it out, unless it is `*`: it names the version of a record in the recording, and a site refuses an old one with 412 |
| `If-None-Match`, `If-Modified-Since` | Leaves it out, unless it is `*`: the answer would have no body when nothing has changed. The browser's cache adds them too |
| One with an empty name or value, or with a sign that is not plain ASCII | Leaves it out: curl, `fetch` and Playwright do not send those alike. An `X-...` header is left out only when it is a secret with an empty value |
| Any other one: `Prefer`, `X-Requested-With`, `X-Tenant-Id`, `api-version`, `Range`... | Sends it as it was recorded |

**A header is a secret by its name or by its value,** with `X-` in front or without. By its name: one with `auth`, `key`, `token`, `secret`, `session`, `signature`, `credential`, `password`, `jwt` or `csrf` in it, and `otp`, `pin`, `sid` and `sig`, also as `X-Otp` and so on. By its value: a JWT, `Bearer ...`, a long text of mixed letters and digits, and an address or JSON with a token or a password in it. So a long id can become a variable too, and the script then asks for it. A UUID, a date and a version are sent as they were recorded, and so are the ids that tell one request from another (`request-id`, `correlation-id`, `trace-id` and `span-id`, with `X-` or without, `X-B3-TraceId`, `X-Amzn-Trace-Id`, `traceparent`, `sentry-trace`, `baggage`...).

**A signature** (`X-Signature`, `X-Amz-Signature`) is a variable, and one variable holds one value. When the page signs each call anew, the site refuses the replay: the recording does not show how to sign.

**Up to version 0.2.0** a secret `X-...` header was a variable only with `token`, `key`, `secret`, `auth` or `csrf` in its name, and any other one, such as `X-Session-Id`, stood in the script and in a saved file. `X-Idempotency-Key` was a variable. So:

- Scripts you already have keep working as they are. Look whether one holds such a secret before you share it. A script you make new reads it from a variable, such as `QADADDY_X_SESSION_ID`, with the recorded value as its default.
- `qadaddy run` makes its tests anew in the same way. From a file saved with its secrets taken out, it stops and names a variable that is not set. Add it to the secrets of your workflow.
- `QADADDY_X_IDEMPOTENCY_KEY` is no longer read. You can take it out of your workflow.
- A recording saved before still holds the secret, and a new script holds it as the default of its variable. Saving the opened file again does not take it out. Record again, or take the value out by hand.

**A header that cannot be sent again has a line in the script**, at its call: `# The header If-Match is not sent: ...`. So has one whose name had a secret in it when the recording was saved: the file has only a stand-in there, and the site does not know that name.

**Left out without a line, because a browser adds them, or curl, `fetch` and Playwright make their own:**

- what a page [cannot set](https://fetch.spec.whatwg.org/#forbidden-request-header): `Accept-Charset`, `Accept-Encoding`, `Access-Control-Request-Headers`, `Access-Control-Request-Method`, `Connection`, `Content-Length`, `Cookie2`, `Date`, `DNT`, `Expect`, `Host`, `Keep-Alive`, `Referer`, `Set-Cookie`, `TE`, `Trailer`, `Transfer-Encoding`, `Upgrade`, `Via`, and every name that begins with `Proxy-` or `Sec-`
- what a browser adds too, though a page could set it: `User-Agent`, `Accept-Language`, `Priority`, `Pragma`, `Cache-Control` when it is `no-cache` or `max-age=0`, `Upgrade-Insecure-Requests`, `Save-Data`, `Device-Memory`, `DPR`, `Viewport-Width`, `Downlink`, `ECT`, `RTT`, `Available-Dictionary`, `Dictionary-ID`, `Attribution-Reporting-...` and `Alt-Used`
- the names of HTTP/2 that begin with `:`

If your page sets `Accept-Language` itself, add it to the script: the recording cannot tell that.

## Unique test data

A room that must have a name of its own can be created once. The second run sends the same name and is refused. Tick the name under **Typed values**, and it gets a short ending that is new in each run:

| Recorded | Sent |
| --- | --- |
| `Boardroom` | `Boardroom qadaddy-7f3a9c` |
| `board-room` (small letters, no space) | `board-room-qadaddy-7f3a9c` |
| `jane@example.com` | `jane+qadaddy-7f3a9c@example.com` |
| `jane+work@example.com` | `jane+work-qadaddy-7f3a9c@example.com` |

- **One ending for the whole run.** The script prints it once, so you can search for it and delete the records. All of them hold `qadaddy-`.
- **The same value changes everywhere** from the moment you typed it: in later bodies, in the query and in the path, also inside a longer text such as a filter, and as `board-room` in the address of the page of "Board room". The Playwright test compares no values. When an answer has a field with that very name, such as a list of rooms by name, it does not look for it.
- **What is offered:** with **Record clicks** on, text that you typed before the call, also when the page sends it in small letters or without its spaces. Without clicks, or when you worked in an embedded frame, it is a guess: plain text in a body that no earlier answer held. The panel says when it is a guess. A longer text with another offered value in it, such as a filter, is then not offered itself, unless it has a page of its own in an address.
- **What is never offered:** ids, secrets, links, numbers, dates, `true` and `false`, what you chose from a list or with a radio button, and everything in the call that signs in. A call that sends a password counts as one, so the name in a sign-up form is not offered either. Nor is a value that also stands where no ending can be put, such as a header, or a body that is neither JSON nor a form: a test must not fail because only half of its values changed. Text typed into a rich text editor is not recorded as typed, so it is not offered when there are clicks.
- **Length:** the value gets up to 15 characters longer, for the second user of the refusal test up to 17. When a field has a limit, the site can refuse it. Record a shorter name then.
- **An address** stays valid. Many mail servers bring `jane+anything@` to the mailbox of `jane@`, but a site can refuse the plus sign.
- **Where it works:** TypeScript, bash, the Playwright test, the refusal test, in which the second user gets an ending of its own, and the load test, in which each round of each user gets a longer one (`qadaddy-1be2ab83-03dd`, up to 22 characters with the space). The browser test does not follow the ticks and types what you typed: it finds rows and buttons by the names in the recording.
- The ticks are saved with the recording, so `qadaddy run` and `qadaddy generate` follow them. An older version opens the file too, and sends the recorded values.

## Clean-up after a run

Each run makes new records. To have them deleted again, also when a step fails, delete them at the end of the recording and tick **Use as clean-up** on those `DELETE` calls. They leave their place and run after the last step, in the recorded order, with the ids of this run. They keep their numbers.

**It deletes only what the same run made.** QADaddy never guesses a delete address. A `DELETE` can be ticked only when all of this is true:

- The id at the end of its address comes, through a ticked link, from the answer to a `POST` that was recorded with `201 Created`, and it is the id of the new record itself. An id from a list, from a read or from a create that answered 200 is not enough: that record can be an old one.
- Nothing in the recording knew the id before that answer.
- The address is the one of the `POST` with the id behind it, so `POST /rooms` and `DELETE /rooms/{id}`, or the same kind of record below one that the run made too, so `DELETE /rooms/{id}/assets/{id}` after `POST /assets`. After `POST /rooms/{id}/assets`, a `DELETE /assets/{id}` cannot be ticked, because the site can have added an old asset.
- The call sends no other value that could name another record.
- No later step needs its answer, such as a cookie or a token that the answer gave or replaced, or needs the record to be gone, such as a read that was recorded with 404. Some sites give a new session with every answer: there, let the `DELETE` calls be the last ones of the recording, and tick the last one first.
- The session is still there at the end: no later sign-out, sign-in or 401.

Otherwise the box is off, and the reason stands next to it. When you untick a link later, the mark has no effect and the panel says so. A room that holds an asset: tick the `DELETE` of the room first.

**In a run:**

- A call is sent only when the run got its id, again with `201 Created`. A record that was never made is skipped.
- A call that fails does not stop the next one. The message names it, such as `Not deleted: step 6, DELETE /api/rooms/0190a7c4-…, got 500.`, and the run fails.
- The first failure of the chain stays the failure of the run, and its exit code stays. What was not deleted is told beside it.
- The newest session and the newest token of the run are used.
- The bash script also cleans up once after Ctrl-C. `qadaddy run` does too, through Playwright. The TypeScript script and the load test do not.
- With `--twice` each of the two runs cleans up after itself. In the load test each round does.

**What stays behind:** a record whose id never came back, because the create got no answer or bash was stopped during it. Only calls with the method `DELETE` can be ticked, not a delete by `POST` or GraphQL. The browser test and the refusal test do not follow the mark.

The marks are saved with the recording, so `qadaddy run` and `qadaddy generate` follow them. An older version opens the file too, and sends the calls at their recorded place.

## Saved recordings

**Save** writes a HAR 1.2 file with the requests in the list, in their order, and one extra field, `_QADaddy`, with the [recorded clicks](#recorded-clicks) and your choices: the origins, the links you unticked, the typed values you ticked, the calls you marked as clean-up, the fields not to check, and the statuses and open calls of the refusal test. Requests you removed with `×` and hidden requests are not in it. **Open** brings it all back, and all outputs are the same as before, byte for byte.

Record with a test account. The panel says on every save that names, email addresses and other values are still in the file.

### What is removed

The panel keeps the secrets in a saved file, so that a script made from it later runs with the recorded session. A file that an older version saved with its secrets taken out still opens, and its scripts ask for each secret. In such a file, and always in [a file of mocks](#the-mocks), each secret is replaced by a stand-in such as `qadaddy-redacted-3`. The same secret gets the same stand-in everywhere. That is how an opened file still shows that the token in step 10 came from step 6.

- **Cookies:** every value, in `Cookie` and `Set-Cookie`. The names, `Path` and the expiry stay, unless a name has a found secret in it.
- **Request headers:** `Authorization` (the scheme word stays), every other header that a script reads from a variable (see [Request headers](#request-headers)), and headers that no script sends with such a name.
- **Requests:** the fields that the script reads from a variable, in a query string, a JSON body or a form. Not the address of a sign-in.
- **Responses:** values under the same names, and under names with `session`, `jwt`, `signature`, `csrf`, `cookie`, `recovery code` or `backup code` in them, or that are exactly `key`, `otp`, `pin`, `sid`, `sig` or `authorization`. Everything inside a field with such a name counts too.
- **In longer texts:** `"password": "..."`, `token=...`, `<password>...</password>`, `Bearer ...`, `://user:password@` and the like, inside a link, a GraphQL query, XML, HTML or JSON within a text. Also the query string in `Referer`.
- **Recorded clicks:** the same secrets, in the texts you typed, the addresses of the pages, the names of the elements and the way to find them, and the name of the variable for what you typed. A password is not in them in the first place.
- **Your choices:** the same secrets, in the fields not to check, the calls not to check, the unticked links, the ticked typed values and the origins to keep. Each gets the stand-in that the requests have, so a choice still fits its call after **Open**. If one no longer fits, the field or the call is checked.
- **JWTs** under any name. The stand-in keeps the expiry time, so the script can still say when the token expires.
- **The same value elsewhere.** A secret that looks like an id is replaced wherever it appears. A long one (12 characters or more) also inside other texts, and percent-encoded. That holds for names too: of fields, parameters, cookies and headers, and for the names of headers in any letter case. A short word used as a password is replaced as the password and where a response repeats it, and nowhere else.

Response headers other than `Content-Type` and `Set-Cookie` are not saved. A user name and password in a URL, and the part after `#`, are not saved. A binary response is saved empty.

### What stays in the file

A file that the panel saves now holds everything, secrets too. In a file whose secrets were taken out, these stay:

- Names, email addresses, ids, texts you typed, and everything else in the responses.
- A secret under a name that is not listed above, for example `pin` or `code` in something you typed. The script sends such a value as it was recorded, and the file needs it for that.
- A secret in the path of a URL, unless it is a JWT or the same value is a secret elsewhere in the recording.
- A secret that the site sends back in another encoding, such as base64, under an ordinary name. Percent-encoding and the escapes of JSON are found.
- A secret in the name of a server, such as `https://<token>.example.com`, in the requests and in the origins to keep.
- The name of a file you uploaded, and its text (but see "In longer texts").
- In a file saved by version 0.2.0 or an older one: a secret in the name of a header or a cookie, in your choices, and in a header such as `X-Session-Id`. See [Request headers](#request-headers).

So look through such a file before you share it, and never share one that the panel saved.

### What the panel says after Save

- **In red: "This file holds your password, cookies and tokens."** The panel says this on each save of a recording. Such a file can sign in as you.
- **"Its secrets were removed before."** The file was opened from one that an older version saved with its secrets taken out, and it is saved as it was.

## The Playwright test

One file, `chain.spec.ts`, with one `test(...)` for the chain and one `test.step(...)` per request, named after its number, method and path (and the operation of a GraphQL call). It imports `@playwright/test` and nothing else, and passes a strict type check. The variables, the linked values, `Origin`, `QADADDY_EMAIL` and the `QADADDY_COOKIE` mode are those of the TypeScript script. What is different:

- **What each step checks.** The status must be the recorded one, also when that is an error such as 404. There are three exceptions, where a replay can rightly get another answer and any 2xx will do: a recorded redirect (Playwright follows it; not that of a sign-in form that reloads the page, whose status must be the recorded one), a recorded 304 (it answered the browser's cache) and a call that got no answer while recording. A value that a later step sends must be in the response of the step that returns it: `data.id, which step 5 sends`. The fields of a JSON response must still be there, with the same types: see [Field checks](#field-checks). So a failure points at the step that went wrong.
- **What a failing run prints.** The step, the status, and the server's answer to a request it refused, as it came: if the server repeats a secret in its error, it shows. An answer that worked is never printed, because it can hold a token. Playwright's own message for a request that got no answer, or that the test's time limit cut off, lists the headers that were sent, cookies and tokens too, so only its first line is kept. For the same reason the test does not use `toBeOK()`, which prints them as well.
- **Cookies.** Playwright's request context keeps the cookies the server sets and sends them back, also a `Secure` one over `http://localhost`, one for a whole domain and one set on a redirect. Like a browser, it shares them between the ports of one host. In the `QADADDY_COOKIE` mode the header of each step is `QADADDY_COOKIE`, and Playwright then sends no other cookie.
- **Missing variables.** They are asked for when the test runs, not when the file is loaded, so the other tests of the project still run.
- **Left-out steps** are skipped steps (`test.step.skip`) at their place, so they are named in the report too. A chain that cannot be replayed fails before its first request.
- **Time.** Playwright stops a test after 30 seconds. A recording with more than 30 calls sets a longer limit by itself: 30 seconds, and 2 more for each call. When your project allows more, that stays.
- **"self-signed certificate" at the first call, but the page works in the browser.** A company that looks into web traffic signs it with a certificate that the browser trusts and Node does not. Set `NODE_USE_SYSTEM_CA=1` (Node 22.19, 24.6 or newer), or `NODE_EXTRA_CA_CERTS=company.pem` with any version.
- **Settings of your project.** The addresses are in the test, so `baseURL` is not used: set `BASE_URL`. `extraHTTPHeaders` and the cookies of a `storageState` are sent too, the headers to every address in the chain; to start without them, put `test.use({ storageState: { cookies: [], origins: [] }, extraHTTPHeaders: {} })` in the file. The whole chain is one test, so it has to fit in one test `timeout` (30 seconds by default). With `retries`, a retry runs the chain from the start, with new cookies, and creates new records.

### Field checks

Each step whose recorded response was JSON checks that the recorded fields are still there and have the same type. It never compares a value, and a failure shows names and types only:

```
+   "data.name is number, recorded as string",
+   "data.assetIds is missing",
```

| Recorded | What is checked |
| --- | --- |
| A text, a number, true or false | The field is there with the same type. `5` and `"5"` differ. `null` fails too |
| `null` | The field is there. Its type can be anything, because `null` does not say what else it can be |
| An object | Each recorded field. New fields are fine |
| An object with ids, numbers or dates as names, or with each record under its own `id`, `key`, `name`, `slug` or `username` | Only that it is an object. The names are data |
| A list with items | The fields that every recorded item has. One item with the field is enough, because a list can hold other kinds of records too. An empty list passes |
| An empty list | That it is a list. An object passes too, because PHP writes an empty object as `[]` |
| Items of several types, or a `null` among them | Nothing about the items |

- **The same call, recorded more than once** (the same method, address, body and status): only the fields that all its responses have are checked, and only types that did not change. So a job that answers `pending` first and `done` later does not fail when the replay asks sooner than you did.
- **Not checked:** responses that are not JSON, that are empty, or that Chrome did not deliver, and redirects, which Playwright follows.
- **To leave a field out,** type its path into **Fields not to check** as the failure prints it. This also leaves out everything below it, in every step. Type `the response` to check no fields at all. The list is saved with the recording.

When a check can fail although nothing is wrong:

- A field is there only sometimes, and the recording does not show it. Leave it out.
- A list had one kind of record in the recording, and has only other kinds in the replay.
- `the response is not JSON`: the site may have answered with a page. Some sites choose between HTML and JSON by the `Accept` header. A test made by an older QADaddy does not send it: make it again from the recording.

### What Playwright stores

A test file made in the panel, or by `qadaddy run` from a file that holds its secrets, holds the recorded ones; the browser test holds the recorded password. Playwright can also write down what the test sends:

- **A trace** holds every request and response in full: the password, the tokens, the cookies and the sign-in response. The configuration that `npm init playwright` makes records one on the first retry (`trace: 'on-first-retry'`). Put `test.use({ trace: 'off' })` in the file to have none.
- **The HTML and blob reports** hold the URL of each request, so also a secret in a query string, and the headers of a request that got no answer.
- The list, line, dot, GitHub, JUnit and JSON reports, and `error-context.md` in `test-results/`, hold what the run prints. `error-context.md` also holds the lines of the test around the failure, so a recorded value that stands there too.

### What the command line tool writes

[`qadaddy run`](../docs/command-line.md) writes into `.qadaddy/`, in the folder you start it in:

| File | What it is |
| --- | --- |
| `<name>.spec.ts` | One test per recording, named after the file: `my room.har.json` becomes `my-room.spec.ts`. The first line says which recording it comes from |
| `playwright.config.mjs` | One worker, tracing off, and only the tests of this run |
| `<name>.failure.md` | Only when the API test of that recording failed: [the file for an AI tool](#the-file-for-an-ai-tool). The next run removes it |
| `results/` | What Playwright writes about a failure. With `--visual` also the pictures that look different: old, new and the difference. Playwright empties it at the start of each run |
| `.gitignore` | Keeps the folder out of git |
| `session.json` | Only after [`qadaddy sign-in`](../docs/command-line.md#sign-in-once): the session of its window, in the `storageState` format of Playwright. It can act as you, so only you may read it. `run` reads it and never removes it or writes over it. The Playwright test and the clicks test that `run` writes load it as `storageState` for a recording that has no sign-in they can replay |

With `--browser` the files are the same, and the tests are browser tests. With `--refusals` they are refusal tests. With `--twice` they are the API tests, and after the second run the config names only the ones that ran in it. Which step failed goes into a file in the temporary folder of your computer, with its number, the status and no text of the server. It is removed after each run. The tests hold no secret, also when the recording does: the values come from the environment. After a failure, `results/` holds what the run printed, so the same rules as above apply: the server's answer to a request it refused is in it as it came. After a browser test that failed, `error-context.md` also holds the text of the page, and so does the HTML report.

With `--visual` one more folder is written, next to the recording and not in `.qadaddy/`: `rooms.har.json-pictures/` for `rooms.har.json`. It is meant for git. [How the pages look](../docs/command-line.md#how-the-pages-look) says what a picture can hold.

With `--accessibility --accept-problems` the test writes one file next to the recording: `rooms.har.json-accessibility.json`, with the known problems. It is meant for git too. [Accessibility problems](../docs/command-line.md#accessibility-problems) says what is in it.

Two things can hold secrets. They are off unless you ask for them after `--`:

- **A trace** (`--trace on`), and in a browser a screenshot or a video too, hold what was typed and shown. A trace holds the password and every token. It is written into `results/`.
- **The HTML report** (`--reporter=html`) can hold the headers of a request that got no answer. Playwright writes it into `playwright-report/` next to `.qadaddy/`, so add that folder to your `.gitignore`. After a failure Playwright opens the report and waits until you press Ctrl+C. Set `PLAYWRIGHT_HTML_OPEN=never` to prevent that.

`run` removes and writes over only tests, configs and files for an AI tool that it made itself. When a file of yours is in the way, it says so and starts nothing. Do not start two runs in one folder at the same time.

### The file for an AI tool

When an API test fails, `qadaddy run` writes `<name>.failure.md` next to it. [How to use it](../docs/command-line.md#when-a-test-fails). It tells, in this order: a task in plain words, the step and what happened, the fields of the recorded request and answer, those of the answer of now, the fields that differ, where the step got its values from, the steps before it, and the code of the step with the command that runs it again.

**It shows no values.** Nothing looks for secrets in it. A text gets in only when it is known to be harmless, and all else is told by its kind:

| In the recording or the answer | In the file |
| --- | --- |
| `{"id": "7f3a...", "error": "The name is in use"}` | `id: uuid` and `error: text, under 20 characters` |
| `/api/rooms/7f3a.../guests?page=2` | `/api/rooms/{uuid}/guests?page={text, under 20 characters}` |
| `Authorization: Bearer eyJ...` | `Authorization: text, 212 characters` |
| A field called `x7Kq2` | `{hidden 1}`, and the same number wherever that name comes again |

- **What is shown.** The method and the status. The kind of a value: `text`, `uuid`, `number`, `true or false`, `null`, `empty`, or a list and how many items it has. The length of a text, from 20 characters on: below that, the length would help to guess a password or a PIN. The usual types of a body, such as `application/json`. The day of the recording.
- **Which names are shown.** Names of fields, headers, cookies, variables, recordings and GraphQL operations, and the parts of a path. Each only when all its words are on a fixed list and there are at most six. The list in `extension/lib/words.ts` holds about 4,000 words that many public APIs use in their names. Any other name becomes `{hidden 1}`.
- **What the error says.** The file tells in its own words what happened, such as a status, a missing variable or `ECONNREFUSED`. Messages of the site, the test and Playwright are not in it. Options that you gave behind `--` are not in it either, only that there were some.
- **What can stay.** A name that is made of ordinary words and still is a real value: the user `admin` in `/users/admin`, or a password such as `password` when an object uses it as the name of a field. How many items and fields there are. So read the file before you give it to anyone.
- **What the AI tool cannot see.** The message of the site, and which value is wrong. It can look for a message of that length in the code of the API, or ask you. The output of the run in your terminal shows what the API answered to a call that it refused, as it came.
- **What is left out.** The fields of a body that is not JSON or a form: the file has its type and size. Of a long answer it has the places that differ first, and says how many are missing.
- **Where the answer comes from.** Playwright's error does not hold a wrong answer with a 2xx status, nor any header. So the config has a line that listens to the answers in the process of the test. The test, its output and its result are the same without it. Only the answers of a test that failed are handed over. They go through a file in the temporary folder of your computer, encrypted with a key that only this run has. It is removed after the run.
- **Text from outside.** The names stand in blocks marked as data, which they cannot end, and the task says not to follow them. Up to six ordinary words in a row can still read like an order, so look at what the tool wants to change.
- **When it cannot be written,** one line says why. The result of the run does not change.

## The refusal test

One file, `refusals.spec.ts`, with one `test(...)` that replays the chain as the Playwright test does, and next to its steps sends calls that the API must refuse. A run names every call that was let through.

**These are calls that should not work.** One that is not refused does its work: it can change or delete something. So use a test system only, with accounts made for testing. The test uses only records that it has just made, with one exception: a setting that has an id of its own looks like a new record in a recording, so the test can change it. Each run leaves new records behind under both accounts. The mark **Use as clean-up** does not count in this test.

**One thing is wrong at a time.** At each step the refused calls go out first, then the real call, then the same call by the second user with its own records. When the real call fails, its refusals prove nothing and the run fails at that step.

| Kind | What is sent | Which steps |
| --- | --- | --- |
| Without sign-in | No cookie, no `Authorization`, no key or token in a header or in the address. The CSRF token stays, so that the site cannot refuse because of that. So does a key that the sign-in call sent too, such as the `apikey` of a project: it belongs to the app. A key that the sign-in call did not send, or any key when no sign-in was recorded, is taken away. A header named as an id, such as `device-id` or `X-Device-Id`, stays, also when its value looks like a key: alone it signs nobody in. `session-id` is a secret by its name, so it counts as a key | Those after the sign-in that were sent with a session, a token or a key. The same call is tested once |
| Without the CSRF token | The first user's cookies and headers, without the header whose name has `csrf` or `xsrf` in it | Writes that were recorded with such a header. Not those with the `RequestVerificationToken` of ASP.NET: it answers 400 when that is missing, as to any wrong call, and the test says so |
| As another user | The second user's own call, with its own session, token or key, and one id of the first user in it: in the address, the query, a JSON body or a form. An invite goes together with its room, and also alone into the second user's own room | Those with the id of a record that an earlier `POST` of the chain made |

**What counts as refused.** The panel has a box for each kind:

| Answer | Result |
| --- | --- |
| 401 or 403 without sign-in, 403 or 419 without the token, 403 or 404 as another user, or the statuses you set | Refused |
| A redirect to an address with `login`, `sign-in`, `auth`, `sso` or the like in it, without sign-in | Refused. The test does not follow it |
| 2xx | **Let through:** `was NOT refused` |
| 400, 408, 422, 429, 5xx, no answer | Never a refusal. The report says `it is not clear whether this is refused` |
| The same answer to a write without sign-in and without the token | Not clear without sign-in: the site may have looked at the token only |
| Anything else | Not clear, until you add the status |
| GraphQL: 200 with errors | Refused when no data came and each error says so, such as `FORBIDDEN` or "not found". Else not clear. With another error and no data, such as an internal one, the report says that nothing was given away |
| GraphQL: 200 with nothing but `null` | Refused for a query. Not clear for a mutation |
| GraphQL: 200 with anything else, such as an error page, broken JSON or `{}` | Not clear |

**Calls that are meant to be open.** Some calls rightly answer without sign-in, and some records are rightly shared. When the page sends the same call before the sign-in too, the failure says so. Such a call stays in the test, because it can answer more for other values. Copy the line that the failure prints into **Calls not to check** and save the recording again: `no sign-in: GET /api/auth/get-session`, `no CSRF token: POST /api/search`, `other user: GET /api/rooms/*`. A `*` stands for an id. Without the words before the colon the call is left out for all three kinds.

**The second account** is in `QADADDY_EMAIL_2` and `QADADDY_PASSWORD_2`. It signs in with the recorded sign-in call, which needs a password and an address or a user name in its body. It must share nothing with the first one, such as a team, and it must be allowed to do the same: when it cannot make its own record, the report says `NOT tested as another user` and why. Without the two variables the other kinds run, and a skipped test names what is missing.

**The numbers.** The panel, the command and the first lines of the file say what became of each recorded call: tested, exactly the same as a tested one, left out for a reason, in **Calls not to check**, sent before the sign-in, sent without a session, or not possible to replay. Together they are all calls. A reason that holds for several calls names their steps.

**A recording without its sign-in.** When no call has a user name and a password in it, the panel and the command say so. QADaddy then takes a call with any cookie, token or key for one that was sent signed in, and can be wrong. Often the site signs in at another address: add it to **Origins to keep** and record again from the sign-in page. One sort of call is left out then, and listed, because the page surely sent it before anybody was signed in. All of this has to be so:

- it holds nothing that could say who is calling, and its cookies came from answers to reads that hold no such thing either, so everybody gets them. Only what can be read and is harmless counts: the headers of a browser, plain words and small numbers, and a GraphQL query whose arguments are all variables. A code, a text or a number in the query itself, a header with a name of its own, or a body in another format does not
- every later call to that address from the first token on, two reads or more among them, has a token or a key
- no recorded answer gave that token

In every other case the call stays in the test. Two cases stay that this cannot see: a site that signs in elsewhere, keeps using the first cookie for the session, and sends some signed-in reads before its first token; and a secret that is one plain word under a name that says nothing. So read the list.

**When a write is let through,** it has done its work. The test goes on, because the next calls are still worth testing. When a real call then fails, because the asset is already in the room for example, the report says which call went through before it.

**Not tested.** The panel and the first lines of the file list these with the reason:

- a step that was recorded with an error or a redirect
- a GraphQL call whose recorded answer held no data, such as an empty list: a refusal would look the same. **A hole there stays unseen** until the list has something in it. Record it with an entry in the list, and it is tested
- a write to a record that was there before the run, also when its id comes from a list, and another user's access to such a record: record its creation too. A `POST` that makes a new record below an old one is tested
- a write that names no record of the run and whose recorded answer gave no id of a new one, such as `PUT /me/settings`, a GraphQL mutation that saves a setting, or a batch with such a part: it can change something that was there before the run. `PUT`, `PATCH` and `DELETE` without an id are always left out. A search by `POST` and a GraphQL call without its text can be among them, because nothing shows that they only read
- without sign-in: a call with a password or a token in its body, and the sign-out
- as another user: a call that needs a token of the first user which no recorded answer gave

**What it cannot see:**

- That a `POST` changed a setting with an id of its own. In the recording it looks like a new record, so the call is tested, and it changes the setting when the site does not refuse it. The same goes for one GraphQL mutation that changes a record of the run and a setting at once. So use a test system only. To leave such a call out, put it into **Calls not to check**.
- An API that answers 200 and says "not allowed" in its text. It is reported as let through.
- A CSRF token in a form field. Only a header is taken out.
- A site that refuses a call without its CSRF token with 400, as some frameworks do. It is reported as not clear. Put the call into **Calls not to check**.

**Secrets.** No password, cookie, token or key is in the file or in what the run prints. Playwright's HTML report is the exception: it holds the headers of a call that got no answer. See [What Playwright stores](#what-playwright-stores).

## The browser test

One file, `clicks.spec.ts`, with one `test(...)` that opens the page you started on and has one `test.step(...)` per action, in the words of the list. It needs a recording with **Record clicks** on and `@playwright/test` 1.50 or newer with its Chromium. The page sends its calls itself, so cookies, tokens and bodies are its own work. The only variables are the addresses (`BASE_URL` is the page, `BASE_URL_2` for example its API at another address) and the secrets you typed, such as `QADADDY_PASSWORD`, with the recorded value as default: the one the sign-in call sent, or else the one typed. One that you set wins. From a file that an older version saved with its secrets taken out, the test asks for each. `QADADDY_EMAIL` has the recorded address as its default.

**How an element is found.** The recorder chooses this in the page at the moment of the click, or of the first key. The first rule that finds exactly one element wins:

1. `data-testid`
2. the role and the name, as a screen reader says them: `getByRole("button", { name: "Create room", exact: true })`
3. the label. This is the rule for password fields, which have no role
4. the placeholder
5. the exact text
6. a short CSS selector: the id, the `name`, a link's address, or a mark of another test tool such as `data-cy`

When none of them finds one element only, the test takes the first rule that finds several and counts: `.nth(1)`. A comment there says that another run may find another element. An element without any name gets a CSS path of tags and places, which breaks when the page is built differently. A hidden copy of an element, under `aria-hidden="true"` or `inert`, does not count: nobody can use it. Ids of records and generated ids such as `radix-12` are not used. What is in a field is never used either. A checkbox that is drawn with CSS is ticked by its label.

**Repeated rows.** When the element is in a row (`li`, `tr`, `article`, or the role `listitem`, `row` or `treeitem`), or holds an id itself, the recorder looks for the id of the record: in the text of the row, in the addresses of its links, and in the attributes `id` and `data-*`. An id counts only when an answer from before the click returned it. **The file keeps that id, where it stood and the kind of row, and nothing else of the row.** So press **Start** before the list is loaded.

- The record was **made while you recorded**: the test takes the id of this run, from the answer of the call that made it. When that answer had no id, it takes the record that is new in the list: in the answer to the same call, with the same query or variables.
- The record was **there before**: the test finds that same record again, wherever it stands in the list now. Its id is then a variable at the top of the test, with the recorded id as its default: `const QADADDY_ROOM_ID = recordId("QADADDY_ROOM_ID", "e2fe…")`. The test uses it in the row and in the addresses it waits for. On another database, set `QADADDY_ROOM_ID` to the id of a record there. A value that is no id, with a quote or a slash in it, is refused. The name comes from the address or the list the id stands in, and each record has its own: `QADADDY_ROOM_ID`, `QADADDY_ROOM_ID_2`.
- **Not certain:** a record was first seen after a write, but holds no text that the write sent. Many pages note each visit with a small write, so this alone does not make the record new. The test keeps the recorded id, and a comment says so. When that record is gone, the test fails. It does not open another one without a word.
- A row in a row, a row that is clicked itself, a menu of a row that is drawn elsewhere, and a list that draws only the rows in sight (the test scrolls) work too. A row may take 20 seconds. When its list took longer than 5 seconds in the recording, it may take twice that time and 10 seconds more.
- **Without an id** the test takes the same number in the list. A comment says so, and the report warns when there are more or fewer than in the recording.
- Short numbers such as `42` do not count as ids. Nor does an id that only a closed shadow root or a drawing holds.

**Questions of the browser.** For `confirm()` the recorder notes whether you pressed OK or Cancel, not what was asked, and the test does the same. `alert()` is closed. For `prompt()` the test presses Cancel, because what you typed is not recorded. A question that was not asked in the recording gets Cancel. The list says `Click "Delete room", then press OK`.

**Which calls are checked.** A call belongs to the action before it, as in the list, so `×` on a request takes it out of this test too.

- Writes (anything but `GET`, `HEAD` and a GraphQL query) that started within a second of the action, or within a second of another call that did.
- Reads that started within a second of the action, or at once (200 milliseconds) after another call that belongs to it. Not later: a page also reads when you scroll or move the mouse over a link, and the recorder does not see that.
- Any call from whose answer a later address needs an id.
- The page loads of [a sign-in form that reloads the page](#what-the-script-contains), when they are steps: the form's POST, and the page before it. The test checks the method, address and status of each, the redirect of the POST as its own status (`303`). A step that answers another status, or a page load that does not come, fails with the number of the step, never with what the server answered: `Step 2, the page load POST /login`. Other page loads are not steps, and the test does not check them.
- Not: a read that the page had already made before a write of the same action, with the same query or variables. That is a refresh, and how often a page does it depends on its speed. Nor left-out steps, calls that got no answer, and the second of two equal calls. Calls are equal when they ask for the same: a date, a time or a random value in them does not count.
- Not: a write that started later, and a call that the page repeats on a timer. The page may have made those by itself. The timer is known on the next page too, by the time between its calls. A line at the top of the test counts all calls that are not checked, by reason. A comment names each such write: `// Not checked: POST /api/ping. It began 7 s after this action, ...`.

**When the page makes a call by itself,** on load or on a timer, it can come before the click in a slow run and after it in a fast one. The test allows both. It knows how many such calls there were since the page was opened (`nth: 2`), so it still fails when a click no longer makes its call. An id is taken from a call that was sent after the action, and from an older one only when no newer one comes within 2 seconds.

A call is recognised by its method, address and path, for GraphQL also by its operation. **Several calls with one name**, with another query or other variables, are told apart by what they ask for. The test names the few variables that differ and stay the same in each run (`like: {"variables.kind":"count"}`), never a date, a random value or a secret. When no call has them, the test takes one that is none of the others, or the only one there is, and its report says that the fields of that answer were not compared. When nothing tells two calls apart, the test checks only what both answers have, and a comment says so. An id in the path must be the one of this run. Ids in a body are not checked, because the page chooses them. Then the status and [the fields](#field-checks) are checked. A call that does not come within 10 seconds fails its step, or within 20 seconds after the page was opened, when that is later. One that took longer than 5 seconds in the recording gets twice that time on top of the 10 seconds.

**When a page moves on right after a call,** as many do after the sign-in, Chrome drops the answer before Playwright can read it. So in Chromium the test reads the answers it checks just before the page gets them. In another browser such a step can fail. Only Chromium was tried.

**What it does not do:**

- It can fail when the page makes a call **once**, on a timer of more than 20 seconds, and that fell within a second after a click while you recorded. Remove the call with `×`.
- It can press in the wrong row when the row holds no id that an answer returned.
- A GraphQL call that sends only a hash, without the text of the query, counts as a write.
- It starts signed out. Record from the sign-in page. Otherwise the panel and the test say so. Or sign in once with [`qadaddy sign-in`](../docs/command-line.md#sign-in-once): `qadaddy run --browser` then starts the test with that session.
- A page at another address that a click led to: the click may be missing. The test waits 5 seconds for the page to come there by itself, and then opens the address.
- Typed names are the same in each run. A field that must be unique fails in the second one.
- The mark **Use as clean-up** does not count: the test presses the delete button where you pressed it, and deletes nothing after a failure.
- The window has the size that Playwright gives it. A page that hides its menu in a smaller window can lack an element.

**Pictures.** With **Compare pictures of the pages** ticked, or `--visual`, the test calls `look(pictures, "02-rooms.png")` before the action that leads to another page, and at the end. `look` waits until the page has loaded nothing for half a second, 5 seconds at most. Then it covers what is new in each run, and leaves out each frame that the page itself may not read. The page gives its texts to the test and gets them back covered, so that no script of a page can read a value. Playwright compares the whole page with `toHaveScreenshot()` and its own tolerance. A difference does not stop the test. A page that moved on by itself has no picture, because nobody knows when that happens. The name is the number and the path of the page, with `id` in place of an id. [What is covered and what stays shaky](../docs/command-line.md#how-the-pages-look).

**Accessibility.** With **Look for accessibility problems** ticked, or `--accessibility`, the test calls `scan(problems, "/rooms/*")` at the same places. `scan` waits in the same way, and then `@axe-core/playwright` looks at the page and at the frames of the same site. What comes back is text from outside: the test takes only the name of the rule, which axe in the test must know, and the HTML tags on the way to the place. The words and the link of a rule come from axe in the test, not from the page. When the page moves on meanwhile, it looks again, three times at most. A result that axe cannot give, or none within 30 seconds, is red. A new problem does not stop the test, so one run shows them all. At the end `tellProblems` names the known ones that are gone, or writes the file when you ask for it. [How to use it](../docs/command-line.md#accessibility-problems).

**What Playwright stores.** A trace holds everything, the password too. The HTML report shows what was typed, so the test types secrets in a way that does not show there, and empties those fields before Playwright writes down what a failed page shows. If the page itself shows a secret, it can be in `test-results/`.

## The load test

A script for k6, written from the same plan as the TypeScript script. How to start it, when it fails and what stays behind is in [docs/outputs.md](../docs/outputs.md#as-a-load-test).

- **One round of one user is the whole recorded chain:** the sign-in, the steps with the ids of this round, then the calls marked with [Use as clean-up](#clean-up-after-a-run). Each round starts with an empty cookie jar for each address and has its own ids, tokens, endings and idempotency keys. Nothing is shared between users. After each round a user waits one second.
- **A step passes** with a status from 200 to 299 or with the recorded one, and when its answer holds each value that a later step sends. It does not check the fields of the answers, as the Playwright test does.
- **Redirects are not followed.** The recording has the call behind a redirect as a step of its own, but for the page that a sign-in form leads to: no later step needs it.
- **A step that fails ends its round.** The clean-up of that round still runs. The failure is a failed check, and the message has the number, the method, the path without its query and the status, never the answer or a secret. An id that a step returned has a placeholder there.
- **The end of the time:** no new round starts. Rounds under way get 30 seconds, with a clean-up 30 seconds for each call, to finish. After that, and after Ctrl-C, k6 cuts them off, and the code that deletes does not run.
- **The lock** looks at every address of the chain, `BASE_URL_2` too, after your variables are read.
- **Secrets.** A load test made in the panel or by `qadaddy generate --format k6` holds the recorded session and secrets, as the other scripts do, and a variable that you set wins. Only one made from a file that an older version saved with its secrets taken out reads them from the environment alone. Do not upload one that holds them to a k6 service.
- **k6 before 2.0** sends no cookie marked `Secure` to `http://localhost`, so a sign-in on this computer can fail there.

## The mocks

A HAR file with the recorded answers, for the `routeFromHAR()` of Playwright 1.50 or newer. How to use it and what it cannot do is in [docs/outputs.md](../docs/outputs.md#as-mocks-for-a-page-test).

- **What is in it:** for each request in the list its method and address and the body of a `POST`, and the status, the `Content-Type` and the text of the answer. No clicks, no dates, no cookies, no other header and no choices of the panel. Only a multipart `POST` keeps its own `Content-Type`, because Playwright needs the boundary in it. The same answers give the same file.
- **One answer for each call,** the newest. A redirect is answered with what it led to, and a 304 as the 200 that the page saw.
- **Secrets** are taken out [as in a saved file](#what-is-removed), also when a script would need them, and also from a file that was cleaned before. A page that gets a stand-in, such as a CSRF token, sends it back, so later calls with it in the address or the body are answered too.
- **Not in it, and named with the reason:** a call that sent a secret which no earlier answer in the file gives, such as a sign-in. A call without an answer, or whose answer Chrome did not deliver. An answer that is no text: no secret can be looked for in it. A `POST` whose body the recording does not have, or whose JSON is not written as `JSON.stringify` writes it. A redirect whose end is not in the recording. The Server Actions and page fetches of Next.js.

## The OpenAPI draft

A JSON file in OpenAPI 3.1. What it is for is in [docs/outputs.md](../docs/outputs.md#as-a-draft-of-an-openapi-file). The secrets are taken out [as in a saved file](#what-is-removed) before anything is read, so a cleaned file gives the same draft as the recording. The same recordings give the same file, in any order.

- **A part of a path is a value** when a ticked link leads to it, when it looks like an id or is a number, or when an answer or a request has it as the `id`, `key`, `name`, `slug` or user name of a record and a noun stands before it.
- **It is fixed** when it is made of [ordinary words](lib/words.ts). An unusual word is also fixed when no noun stands before it, and it is in the names of the API's own fields, or an id follows it, or its answer is a list. The name of a program file at the end of a path is fixed too: letters, joined by `-` or `_`, and an ending such as `.php`, `.aspx`, `.jsp` or `.cgi`, so `/session_checker.php` and `/search.php` are two paths. What one call proves holds for all calls with the same start.
- **Anything else is in doubt:** a parameter, named by its place. A parameter has the name of the noun before it: `roomId`, and `roomId2` when that one is taken.
- **Kinds:** each kind that was seen, so `null` and a text give both. An object whose keys are ids, dates or the names of its records has `additionalProperties`, and the keys are not in the file. Parameters and form fields are texts. Below 20 levels nothing is described.
- **Links** are the ticked ones into a path, a query parameter or a header. They stand under the status of the answer that gave the value. An id that both addresses have goes along as `$request.path`. A link into a body, or into the sign-in, has no place in OpenAPI and is named.
- **Sign-in:** an open call has `security: []`. It needs a 2xx without any cookie, token or key, in a recording that shows cookies or tokens elsewhere: Chrome takes them out of a HAR that it exports. A closed one was refused with 401 without a sign-in, and worked with exactly one kind.
- **A name with a found secret in it** is not in the file, also when it has other capital letters: of a header, a cookie, a parameter, a field, a server or a type. It can be a secret of any recording of the file. A secret with fewer than 12 signs is found only as a whole word of the name, and not when it is an ordinary word.
- **Two servers:** each path names its own. A path that both have is described once, and named.

## The collection

A Postman collection v2.1, for Postman and for Bruno, which turns the scripts in it into its own. How to use it is in [docs/outputs.md](../docs/outputs.md#as-a-collection-for-postman-and-bruno). It holds the recorded values, so it runs with no other file; a file that an older version saved with its secrets [taken out](#what-is-removed) gives a collection with empty variables. The secrets that the clean-up finds are hidden in its notes. The same recording gives the same file, byte for byte, also after it is saved with its secrets.

- **The requests** are those of the TypeScript script: the same order, headers, ticked links, [unique values](#unique-test-data) and [clean-up](#clean-up-after-a-run). A step that cannot be sent is not in it and is named.
- **Variables:** `BASE_URL` has the recorded address, with numbered ones for more addresses. A secret has the name that the scripts use, with its recorded value; one whose value has two braces in a row, or a brace at its start or end, has none and is named, because the tools would read a variable there. A user name or address of a sign-in has its recorded value, as in the scripts. `rooms10_data_id` is the field `data.id` in the answer to step 10. `json_of_`, `number_of_` and `url_of_` before a name are the same value, written for a JSON text or an address.
- **Before a request** a script looks whether each variable in it has a value, and the first one looks for all secrets of the run. When one is missing, the request is not sent, and the run fails with its name.
- **After a request** a script checks the recorded status and saves what later requests send. When the status is another one, or such a field is missing, nothing else of the chain is sent. Only the clean-up still runs, for the records that this run made. When the step that signs in answers 401 or 403, its test fails with the message of a refused sign-in, and nothing after it is sent, not even the clean-up. After a recorded redirect, a 304 or a call without an answer, a success will do too.
- **An id** can be a text or a number, also 0. A number that is too long for JSON is refused, because it was rounded. The clean-up deletes nothing with 0, a negative number or a fraction.
- **Cookies** are kept by the tools themselves. The first request deletes those of an older run, so each run starts without a session, as the scripts do. The Postman app allows that only for a domain that is in the allowlist under **Cookies**. Otherwise its console says that they are still there. When the session cookie is a variable (`QADADDY_COOKIE`), the cookies of the tool are not used for that request. A CSRF token that the page read from an answer is a variable. One that it read from a cookie is a secret with its recorded value, as in the scripts.
- **A recorded text in double braces,** such as `{{name}}` or `{{$guid}}`, arrives as it was recorded. In JSON its first brace is written as `\u007b`. Elsewhere the variable `qadaddy_brace` stands for it.
- **In Bruno** the ids of a run are runtime variables, because Bruno writes a changed variable of the collection into its files.

## How links are found

For every request, the recorder looks at each URL path segment, each query parameter value, each field of a JSON body, each field of a form-encoded or multipart body, and each request header except `Cookie`, `Origin`, `Referer`, `Host` and `Content-Length`. If an earlier response's JSON holds exactly the same value, that is a link. For a header such as `Authorization: Bearer abc123def456`, the part after the scheme word is compared, and the script puts the word back. When several earlier responses hold it, the earliest one wins, because that is the step that created it.

Only id-like values are matched, so common values never link by chance:

- UUIDs
- numbers with 6 or more digits
- opaque tokens: 12 or more characters from `A-Z a-z 0-9 _ . -` with at least one letter and one digit, with or without `=` at the end
- the same with `~ : + /` too: base64 tokens, URNs, `gid://...` ids. Paths and media types look like this as well, so such a value is linked when an earlier response returned it, and is not reported as "Stays hard-coded" when none did

Booleans, short numbers, ordinary words, URLs and timestamps are skipped. This means a short numeric id such as `/users/42` is not linked.

A left-out step is neither the source nor the target of a link. Its response is not JSON, so it is only searched as text, to find a later value that came from it.

## Limits

What this version does not handle is listed in [docs/limits.md](../docs/limits.md).

## Tests

Needs Node 22.18 or newer, and `npm ci` once. From the project root, this checks the types, builds the extension and runs its tests, with those of the command line tool:

```sh
npm test
```

The tests that run a generated script (`*.e2e.test.ts`) start small local servers and need `bash`, `curl` and `jq`. `run.e2e.test.ts` starts each script with its own run command, the TypeScript one also with Node 22.18.0 when nvm has it or `LOWEST_NODE_BIN` points to it. `real-site.e2e.test.ts` is a web app with its page on one address and its API on another: a bearer token from the sign-in, REST and GraphQL.

The end-to-end check against the demo site is in `demo/`: it builds the site, generates both scripts and the Playwright test from `test/fixtures/demo-csrf-chain.har.json`, `test/fixtures/demo-api-key-chain.har.json`, `test/fixtures/demo-share-chain.har.json` and `test/fixtures/demo-action-chain.har.json`, runs each twice and checks the server for new ids. It needs an install of its own:

```sh
npm ci && cd demo && npm install && npm test
```

The same command runs the panel's own tests (`demo/tests/panel*.spec.ts`) and those of the recorded clicks (`demo/tests/clicks*.spec.ts`), presses without a click (`demo/tests/presses.spec.ts`), the way elements are found (`demo/tests/locators.spec.ts`) and the browser test (`demo/tests/browser*.spec.ts` and `demo/tests/timing.spec.ts`): they load the built `panel.html` in Chromium with a stand-in for `chrome.devtools`, and are skipped when no Chromium is installed. `demo/tests/cli-load-test.spec.ts` starts a small load test of the demo site with the real k6, and is skipped when no k6 is installed. The other tests of the load test run the script in Node, with a stand-in for k6 (`test/k6-stand-in.ts`).

## Files

Chrome loads what `npm run build` makes of these in `dist/extension/`: a `.js` file for each `.ts` file, with the other three as they are.

- `manifest.json`, `devtools.html`, `devtools.ts`: register the DevTools panel
- `panel.html`, `panel.ts`: the panel. The only code that calls `chrome.*`. `panel-parts.ts` holds the elements of the page and the small parts of it, `panel-clean-up.ts` the mark on a `DELETE`, `panel-mocks.ts` the button for the mocks, `panel-openapi.ts` the one for the OpenAPI draft, and `panel-postman.ts` the one for the collection
- `lib/recording.ts`: from a recording to its steps, links and scripts, and to and from a HAR file
- `lib/recorder.ts`: the recorder that the panel puts into the page, with the rules for finding an element again (`lib/recorder-locators.ts`) and for what an element is and how it is named (`lib/recorder-elements.ts`). The only code that runs there
- `lib/actions.ts`: makes the list of actions from what the recorder noted, finds the calls of each, and says them in words
- `lib/redact.ts`: takes the secrets out of a recording that is saved, with `lib/redact-text.ts` (secrets inside a text, and their stand-ins)
- `lib/redact-choices.ts`: the same for your choices
- `lib/stand-ins.ts`: finds those stand-ins again in an opened file
- `lib/headers.ts`: which recorded request headers a script sends, which are a secret and which are left out
- `lib/har.ts`: filters recorded entries, counts the hidden ones, merges the two copies of a service worker's call, turns them into steps and marks the ones a script cannot replay
- `lib/correlate.ts`: finds the links, and the values that only a left-out step returned
- `lib/plan.ts`: works out what a script needs, and each step in words, with `lib/plan-fields.ts` (the fields of a request and the names of their variables) and `lib/run-command.ts` (how a script is run)
- `lib/typed-values.ts`: which values were typed and where each is sent, with `lib/typed-texts.ts` (the texts of the requests) and `lib/endings.ts` (where the ending goes in a text)
- `lib/codegen.ts`, `lib/bash.ts`: write the TypeScript script and the bash script, with `lib/shell.ts` (quoting for bash)
- `lib/k6.ts`: writes the load test
- `lib/mocks.ts`: writes the mocks, and says which calls cannot be in them
- `lib/openapi.ts`: writes the OpenAPI draft, with `lib/openapi-calls.ts` (what is read from each call, and which cannot be described), `lib/openapi-paths.ts` (which parts of a path are parameters), `lib/openapi-schema.ts` (the kinds of the fields), `lib/openapi-links.ts` (the links), `lib/openapi-names.ts` (which names have a secret in them) and `lib/openapi-sign-in.ts` (what is proven of the sign-in)
- `lib/postman.ts`: writes the collection for Postman and Bruno, with `lib/postman-text.ts` (the requests and the names of the variables) and `lib/postman-scripts.ts` (the scripts of a request)
- `lib/words.ts`: the ordinary words of an API. A name that is made of them can be shown
- `lib/clean-up.ts`: which `DELETE` calls can run as clean-up, and why the others cannot, with `lib/clean-up-plan.ts` (what each needs from the answers of the run), `lib/clean-up-code.ts` (the clean-up of the TypeScript script, the Playwright test and the load test) and `lib/clean-up-bash.ts` (the one of the bash script)
- `lib/calls.ts`: which recorded calls are equal, and how the browser test tells calls with one name apart
- `lib/records.ts`: the variables of the browser test for records that were there before
- `lib/timers.ts`: which recorded calls came from a timer of the page
- `lib/playwright.ts`: writes the Playwright test. The command line tool in `cli/` uses `lib/` as it is
- `lib/browser-test.ts`: writes the browser test from the actions and their calls, with `lib/browser-calls.ts` (which calls each action waits for), `lib/browser-plan.ts` (the plan of the test, and where the ids come from), `lib/browser-code.ts` (an element and an action as code), `lib/page-ends.ts` (where a page ends, and when it has loaded), `lib/browser-pictures.ts` (the name of a picture and how it is covered), `lib/browser-accessibility.ts` (how a page is looked at for accessibility problems, and how a place is named) and `lib/browser-helpers.ts` (the other helpers the test brings with it)
- `lib/refusals.ts`: which calls of a chain must be refused when something is missing, what counts as refused, and the choices saved for it, with `lib/refusal-steps.ts` (what each recorded call is and holds)
- `lib/refusal-test.ts`: writes the refusal test, with `lib/refusal-helpers.ts` (the helpers the test brings with it)
- `lib/fields.ts`: the names and types of the fields in each response, and the check both Playwright tests make with them
- `lib/types.ts`: the types that more than one module uses
- `test/`: the tests, the hashes of what the code before the port to TypeScript wrote (`baseline.json`), a file that it saved (`saved/`) and the six recorded fixtures: `demo-csrf-chain` (the demo site: sign-in, then a CSRF token sent in a header on each write), `demo-api-key-chain` (the demo site: sign-in, create an API key, then writes that send the key in `X-Api-Key` and no cookie), `demo-share-chain` (the demo site: share a room, four ids deep, where the invite's id comes from a call that needed the room's id), `demo-action-chain` (the demo site: a Server Action between the JSON calls), `demo-signin-chain` (the demo site before it asked for that token; unit tests only) and `clock-room-chain` (a bearer token in a header, no sign-in)

The `lib/` modules are pure (no `chrome.*`), so their tests run in Node. The exceptions are the functions in the three `recorder` modules, which need a page.

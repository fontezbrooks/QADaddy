# Network Chain Recorder (Chrome extension)

Records the API calls a page makes while you use it, then writes a script that replays the whole chain. The script passes ids from earlier responses to later requests instead of hard-coding them, so it works on a second run.

Example: on the demo site, create a clock, create a room, add the clock to the room. The generated script creates a new clock and a new room each time and puts that clock in that room.

Version 0.1.0. It is a DevTools panel, so DevTools must be open while you record.

## Load it in Chrome

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose this `extension/` folder.
4. If DevTools is already open on a tab, close and reopen it. The panel is added when DevTools opens.

Needs Chrome 110 or newer. The extension asks for no permissions.

## Use it on the demo site

1. Set up and start the demo site as the [root README's quick start](../README.md#quick-start-record-copy-run) says, then open http://localhost:3000 and sign in as `demo@example.com` with the password `demo-password`. Stay signed in until the script has run.
2. Open DevTools (F12, or Cmd+Option+I on a Mac) and choose the **Chain Recorder** tab. It may be behind the `»` menu.
3. Check **Origins to keep**. It is filled in with the page's origin, `http://localhost:3000`.
4. Optional: enter a number of seconds in **Stop after** to stop automatically.
5. Click **Start recording**. For now, start after the sign-in: the [root README's quick start](../README.md#quick-start-record-copy-run) says why.
6. In the page: add a clock, add a room, then add the clock to the room.
7. Click **Stop recording** (or wait for the timer).
8. Read **Detected links**. You should see two:
   - `step N URL path ← step M response .data.id` (the room id)
   - `step N body .assetId ← step K response .data.id` (the clock id)
9. Choose **TypeScript** or **bash**, click **Copy**, and save the script as `chain.mts` or `chain.sh`.
10. Run it. The session cookie and the CSRF token are redacted, so pass them in. In the DevTools **Network** tab, click the `assets` request with the method POST and copy the values of its `Cookie` and `X-CSRF-Token` request headers:

```sh
COOKIE='better-auth.session_token=...' X_CSRF_TOKEN='...' bash chain.sh
COOKIE='better-auth.session_token=...' X_CSRF_TOKEN='...' node chain.mts   # Node 23.6 or newer runs it directly
```

The panel shows a note that no sign-in call was recorded. That is expected here. Headers are not linked to earlier responses yet, so the script cannot take the CSRF token from the `GET /api/csrf` call it recorded.

Run it again: you get a second clock and a second room with new ids.

## The panel

| Control | What it does |
|---|---|
| Origins to keep | Comma separated origins, for example `https://api.example.com, https://example.com`. Only fetch/XHR calls to these are kept. Empty keeps every origin. You can change it after recording. |
| Stop after | Optional timer in seconds. Empty means record until you click Stop. |
| Start / Stop recording | Start clears the previous recording. |
| `×` next to a request | Leaves that request out of the script, for example the page's list refreshes. |
| Detected links | Each ticked link replaces a recorded value with the value from an earlier response. Untick a link that is wrong and that value stays as recorded. |
| "Stays hard-coded" (red) | An id-like value in a request that no earlier recorded response returned. The record was probably created before you pressed Start. Record its creation too, or the replay will reuse the old record. |
| Redact secrets | On by default. Secret values (headers, query parameters, JSON body fields and form fields, see below) are left out of the script and must be supplied as environment variables. When it is off, the script holds the recorded values as defaults. |

## What the script contains

- **Variables at the top.** `BASE_URL` (plus `BASE_URL_2`... when more than one origin was recorded) and one variable per secret header: `AUTHORIZATION`, `COOKIE`, and `X-...` headers whose name contains `token`, `key`, `secret`, `auth` or `csrf`. Each can be overridden with an environment variable of the same name.
- **Secrets in a query string, a JSON body or a form.** A query parameter, a JSON body field, or a field of a form-encoded (`application/x-www-form-urlencoded`) or multipart body whose name contains `password`, `passwd`, `passphrase`, `passcode`, `pwd`, `secret`, `token`, `credential`, `api_key`, `access_key` or `private_key` (any case, `apiKey` too) becomes a variable named after it: `password` gives `PASSWORD`, `newPassword` gives `NEW_PASSWORD`, `{ "tokens": { "access": ... } }` gives `TOKENS_ACCESS`, the form field `user[password]` gives `PASSWORD`. Two different values under one name give `PASSWORD` and `PASSWORD_2`. A linked value is never treated as a secret, and only non-empty strings are, so `max_tokens: 1024` stays as recorded in JSON (a form has no numbers, so there `max_tokens=5` becomes a variable). In a form-encoded body the value you supply is percent-encoded for you; in a multipart body it is sent as typed. Uploaded files are not searched. The match is on the name alone: a secret under a plain name such as `key` or `pin` is not caught.
- **Sign-in and cookies.** When a recorded response set a cookie, the script keeps a cookie jar and no `COOKIE` variable: bash gives `curl` one file per origin in a private temporary folder that is deleted when the script ends, also after an error; TypeScript keeps the cookies in memory. A cookie goes back only to the origin that set it, and `Path`, `Expires`, `Max-Age` and deletion are followed. When cookies were sent that no recorded response set first, the session is older than the recording: the script then has `COOKIE` (`COOKIE_2`... for a second origin) and sends it on every step to that origin, and the panel shows a note.
- **`EMAIL`.** In the body of a step that sends a password (JSON or form), a field named `email` becomes the variable `EMAIL`. It is optional: the recorded address is its default, with **Redact secrets** on or off.
- **Headers.** Only secret headers, `Content-Type`, `Origin` and other `X-...` headers are replayed. `Origin` is sent on the steps recorded with one, as the `BASE_URL` it was recorded for. Browser headers such as `User-Agent` are dropped.
- **What is not printed.** The response to a step that sends a password, and the first response to set a cookie, can hold a session token. `runChain()` still returns them, but neither script prints them.
- **Left out.** Next.js page fetches (`?_rsc=...`) are not steps.
- **Errors.** Both scripts stop at the first request that returns an HTTP error and print the response.
- **TypeScript.** Exports `async function runChain()`, which uses `fetch` and returns every response. The last lines run it and print the result; delete them to import `runChain` from other code.
- **bash.** Needs `curl` 7.76 or newer and `jq`. It prints each step to stderr and the last response to stdout.

## How links are found

For every request, the recorder looks at each URL path segment, each query parameter value, each field of a JSON body and each field of a form-encoded or multipart body. If an earlier response's JSON holds exactly the same value, that is a link. When several earlier responses hold it, the earliest one wins, because that is the step that created it.

Only id-like values are matched, so common values never link by chance:

- UUIDs
- numbers with 6 or more digits
- opaque tokens: 12 or more characters from `A-Z a-z 0-9 _ . -` with at least one letter and one digit

Booleans, short numbers and ordinary words are skipped. This means a short numeric id such as `/users/42` is not linked.

## Limits

What this version does not handle is listed in the [root README](../README.md#what-it-doesnt-handle-yet).

## Tests

No dependencies. From the project root, this runs the extension's tests:

```sh
node --test
```

The tests that run a generated script (`*.e2e.test.js`) start small local servers and need `bash`, `curl` and `jq`.

The end-to-end check against the demo site is in `demo/`: it builds the site, generates both scripts from `test/fixtures/demo-signin-chain.har.json` and `test/fixtures/demo-csrf-chain.har.json`, runs each twice and checks the server for new ids. It needs an install:

```sh
cd demo && npm install && npm test
```

## Files

- `manifest.json`, `devtools.html`, `devtools.js`: register the DevTools panel
- `panel.html`, `panel.js`: the panel. The only code that calls `chrome.*`
- `lib/har.js`: filters recorded entries and turns them into steps
- `lib/correlate.js`: finds the links
- `lib/codegen.js`: writes the TypeScript and bash scripts
- `test/`: the tests and the three recorded fixtures: `demo-csrf-chain` (the demo site as it is now: sign-in, then a CSRF token sent in a header on each write), `demo-signin-chain` (the demo site before it asked for that token) and `clock-room-chain` (a bearer token in a header, no sign-in)

The three `lib/` modules are pure (no `chrome.*`), so they run under `node --test`.

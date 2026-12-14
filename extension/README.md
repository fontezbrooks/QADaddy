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

1. Start the demo site from the project root: `node server.mjs`, then open http://localhost:3000.
2. Open DevTools (F12, or Cmd+Option+I on a Mac) and choose the **Chain Recorder** tab. It may be behind the `»` menu.
3. Check **Origins to keep**. It is filled in with the page's origin, `http://localhost:3000`.
4. Optional: enter a number of seconds in **Stop after** to stop automatically.
5. Click **Start recording**.
6. In the page: add a clock, add a room, then add the clock to the room.
7. Click **Stop recording** (or wait for the timer).
8. Read **Detected links**. You should see two:
   - `step N URL path ← step M response .data.id` (the room id)
   - `step N body .assetId ← step K response .data.id` (the clock id)
9. Choose **TypeScript** or **bash**, click **Copy**, and save the script as `chain.ts` or `chain.sh`.
10. Run it. The token is redacted, so pass it in:

```sh
AUTHORIZATION='Bearer demo-token' bash chain.sh
AUTHORIZATION='Bearer demo-token' node chain.ts     # Node 23.6 or newer runs .ts files directly
```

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
| Redact tokens | On by default. Secret header values are left out of the script and must be supplied as environment variables. |

## What the script contains

- **Variables at the top.** `BASE_URL` (plus `BASE_URL_2`... when more than one origin was recorded) and one variable per secret header: `AUTHORIZATION`, `COOKIE`, and `X-...` headers whose name contains `token`, `key`, `secret`, `auth` or `csrf`. Each can be overridden with an environment variable of the same name.
- **Headers.** Only secret headers, `Content-Type` and other `X-...` headers are replayed. Browser headers such as `User-Agent` are dropped.
- **Errors.** Both scripts stop at the first request that returns an HTTP error and print the response.
- **TypeScript.** Exports `async function runChain()`, which uses `fetch` and returns every response. The last lines run it and print the result; delete them to import `runChain` from other code.
- **bash.** Needs `curl` 7.76 or newer and `jq`. It prints each step to stderr and the last response to stdout.

## How links are found

For every request, the recorder looks at each URL path segment, each query parameter value and each field of a JSON body. If an earlier response's JSON holds exactly the same value, that is a link. When several earlier responses hold it, the earliest one wins, because that is the step that created it.

Only id-like values are matched, so common values never link by chance:

- UUIDs
- numbers with 6 or more digits
- opaque tokens: 12 or more characters from `A-Z a-z 0-9 _ . -` with at least one letter and one digit

Booleans, short numbers and ordinary words are skipped. This means a short numeric id such as `/users/42` is not linked.

## Limits of this version

- Request headers are not correlated. A CSRF token returned by one call and sent as a header on the next is replayed with its recorded value.
- Tokens inside a request body or a query string are not redacted. Check the script before sharing it.
- Cookies set by the server during the chain are not carried between steps. HttpOnly cookies may not appear in the recording at all.
- Values typed by the user (names, titles) are replayed as recorded. A field that must be unique will fail on the second run.
- No support for multipart uploads, WebSockets, or values that change on every run (nonces, timestamps).
- Response bodies that are not JSON are not searched.
- A replay creates real data. Point `BASE_URL` at a sandbox.

## Tests

No dependencies. From the project root, this runs the demo site's tests and the extension's tests:

```sh
node --test
```

The end-to-end check starts the demo server on a free port, generates both scripts from `test/fixtures/clock-room-chain.har.json`, runs each twice and checks the server for new ids. It needs `bash`, `curl` and `jq`. To see its full transcript:

```sh
node extension/test/e2e.test.js
```

## Files

- `manifest.json`, `devtools.html`, `devtools.js`: register the DevTools panel
- `panel.html`, `panel.js`: the panel. The only code that calls `chrome.*`
- `lib/har.js`: filters recorded entries and turns them into steps
- `lib/correlate.js`: finds the links
- `lib/codegen.js`: writes the TypeScript and bash scripts
- `test/`: unit tests, the end-to-end check and the recorded fixture

The three `lib/` modules are pure (no `chrome.*`), so they run under `node --test`.

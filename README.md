# apiDaddy: Network Chain Recorder

A Chrome DevTools panel that records the API calls a page makes while you use it, then writes a script that replays the whole chain. The script takes ids from earlier responses and passes them to later requests, so a second run creates new records instead of reusing the recorded ones. You get TypeScript (`fetch`) or bash (`curl` and `jq`).

![The Chain Recorder panel after recording on the demo site: 11 requests, two detected links and the generated bash script](docs/panel.png)

The panel above shows the recording that ships with the tests: create a clock, create a room, add the clock to the room. With the list refreshes removed, the script it writes is:

```bash
echo '1. POST /api/assets' >&2
R1=$(call -X POST "${BASE_URL}/api/assets" \
  -H "Authorization: $AUTHORIZATION" \
  -H 'Content-Type: application/json' \
  --data-raw '{"type":"clock","name":"Lobby clock","timezone":"America/Chicago"}')
R1_DATA_ID=$(jq -er '.data.id' <<<"$R1")

echo '2. POST /api/rooms' >&2
R2=$(call -X POST "${BASE_URL}/api/rooms" \
  -H "Authorization: $AUTHORIZATION" \
  -H 'Content-Type: application/json' \
  --data-raw '{"name":"Boardroom"}')
R2_DATA_ID=$(jq -er '.data.id' <<<"$R2")

echo '3. POST /api/rooms/{rooms2.data.id}/assets' >&2
BODY=$(jq -c --arg v1 "$R1_DATA_ID" 'setpath(["assetId"]; $v1)' <<<'{"assetId":null}')
R3=$(call -X POST "${BASE_URL}/api/rooms/${R2_DATA_ID}/assets" \
  -H "Authorization: $AUTHORIZATION" \
  -H 'Content-Type: application/json' \
  --data-raw "$BODY")
```

The room id in the third URL and the asset id in its body come from the first two responses. The token is left out and read from the `AUTHORIZATION` environment variable.

## Install

Needs Chrome 110 or newer. The extension asks for no permissions.

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the `extension/` folder of this repo.
4. If DevTools is already open on a tab, close and reopen it. The panel is added when DevTools opens.

## Quick start: record, copy, run

1. Start the demo site with `node server.mjs` and open http://localhost:3000.
2. Open DevTools (F12, or Cmd+Option+I on a Mac) and choose the **Chain Recorder** tab. It may be behind the `»` menu.
3. Click **Start recording**.
4. In the page: add a clock, add a room, then add the clock to the room.
5. Click **Stop recording**, choose **TypeScript** or **bash**, and click **Copy**.
6. Save the script as `chain.sh` or `chain.ts` and run it:

```sh
AUTHORIZATION='Bearer demo-token' bash chain.sh
AUTHORIZATION='Bearer demo-token' node chain.ts     # Node 23.6 or newer runs .ts files directly
```

Run it again and you get a second clock and a second room with new ids.

This uses the older demo, which has no sign-in. To record on the Next.js demo with real sign-in, see [The demo sites](#the-demo-sites).

[extension/README.md](extension/README.md) is the full reference: every panel control, what the script contains, and the rules for finding links.

## What it handles

- `fetch` and XHR calls to the origins you choose, in the order they happened.
- Ids passed from one call to the next in a URL path, a query parameter, a JSON body or a form field. UUIDs, numbers with 6 or more digits and opaque tokens are matched.
- Secret headers (`Authorization`, `Cookie`, and `X-...` headers named like a token or key). They are left out of the script and read from environment variables.
- Secrets in a query string, a JSON body, a form-encoded body or the text fields of a multipart body, found by name (`password`, `token`, `api_key`, `secret`...). A recorded sign-in gives a script that reads `PASSWORD` from the environment.
- Sign-in. When the recording holds the call that signs in, the script signs in itself: it keeps the cookies the server sets and sends them on the later steps, reads `PASSWORD` from the environment, and takes the address from `EMAIL` (optional; the recorded address is the default).
- The `Origin` header, which many sites check on a sign-in or a write. It follows `BASE_URL`.
- More than one origin in one chain. A cookie set by one origin is never sent to another.
- Values no earlier response returned. The panel marks them in red, so you know the replay would reuse an old record.

## What it doesn't handle yet

- Request headers are not correlated. A CSRF token returned by one call and sent as a header on the next is replayed with its recorded value.
- Secrets are found by the name of the field, not by its value. A secret under a plain name (`key`, `pin`), in a URL path, inside an uploaded file, or in a body that is neither JSON nor a form (XML, plain text) is not redacted. Check the script before sharing it.
- A login form that the browser submits itself, with a full page load, is not recorded: only `fetch` and XHR calls are. Its password never reaches the script, and the script cannot sign in that way.
- Form values have no type, so every non-empty form field with a secret-looking name becomes a variable, `max_tokens=5` included. A value typed at run time is sent as UTF-8, whatever charset the form was recorded with.
- A recording that starts after the sign-in, or whose sign-in Chrome never delivered (the page loaded a new page right after it), cannot sign in. The panel says so, and the script reads a live session cookie from `COOKIE`. With **Redact tokens** off that script contains the recorded session cookie.
- The cookie jar is small. It keeps what recorded calls set, per origin, and follows `Path`, `Expires`, `Max-Age` and deletion. It does not send cookies the page had before the first recorded call or that the page's own JavaScript set (a CSRF cookie from the page load, an analytics cookie), it does not share a cookie between subdomains or ports (`Domain` is not read), and the TypeScript script misses a cookie set on a redirect.
- `BASE_URL` must be an origin the site trusts, written without a trailing slash, because `Origin` is sent as `BASE_URL`. A site may accept `http://localhost:3000` and refuse `http://127.0.0.1:3000`.
- A sign-in that is rate limited stops the script with the server's 429 answer. Wait and run it again.
- Next.js page fetches (`?_rsc=...`) are left out of the chain. A Server Action is not recognised and is replayed as recorded.
- `EMAIL` is a common shell variable. If yours is set, the script signs in with that address.
- Values typed by the user (names, titles) are replayed as recorded. A field that must be unique will fail on the second run.
- No support for file uploads (a multipart body is replayed as text, which breaks a binary file), WebSockets, or values that change on every run (nonces, timestamps).
- Response bodies that are not JSON are not searched.
- A replay creates real data. Point `BASE_URL` at a sandbox.

## The demo sites

Two small sites to record against. On both you create assets (clocks, IP streams, videos), create rooms, and add assets to rooms. Every action is a JSON API call and the server makes every id, so later calls must reuse ids from earlier ones.

Both use port 3000 by default, so run one at a time.

### `server.mjs`: no sign-in

```sh
node server.mjs
```

Open http://localhost:3000. Needs Node 20 or newer and has no dependencies. Settings, the API tables and a `curl` example are in [docs/demo-api.md](docs/demo-api.md).

The quick start and the extension's tests still use this one.

### `demo/`: Next.js with real sign-in

The same site as a Next.js app. You sign in with an email and a password, the session is an HttpOnly cookie, and every asset and room belongs to the user who made it.

```sh
cd demo
npm install
cp .env.example .env.local
```

Set `BETTER_AUTH_SECRET` in `.env.local` to a random value (`openssl rand -base64 32` prints one). Then:

```sh
npm run dev
```

Open http://localhost:3000 and sign in as `demo@example.com` with the password `demo-password`. Needs Node 22 or newer. Settings, the API tables and the tests are in [demo/README.md](demo/README.md).

To record and replay on `demo/`:

1. Open the sign-in page, click **Start recording**, then sign in and do the three actions from the quick start.
2. Run the script with the password. It signs in by itself:

```sh
PASSWORD='demo-password' bash chain.sh
PASSWORD='demo-password' node chain.mts             # .mts, so Node reads it as a module whatever package.json is nearby
```

The site trusts `http://localhost:3000` only, so leave `BASE_URL` alone or set it to exactly that. The production build allows 3 sign-ins in 10 seconds; a fourth stops the script with a 429.

If you start recording after signing in, the script cannot sign in. The panel shows a note, and the script asks for a live session cookie instead: copy the `Cookie` request header of an `/api/` request from the **Network** tab and pass it in `COOKIE`.

## Repo layout

- `extension/`: the Chrome extension. `lib/` holds the pure logic (filtering, link detection, script writing); `panel.js` is the only code that calls `chrome.*`.
- `server.mjs`, `public/index.html`: the older demo site, with no sign-in.
- `test/`: the older demo site's API tests. The extension's tests are in `extension/test/`.
- `demo/`: the Next.js demo site with real sign-in. It has its own dependencies and its own tests in `demo/tests/`.
- `docs/`: the older demo's API reference and the screenshot above.

## Tests

No dependencies. From the repo root, this runs the older demo site's tests and the extension's tests:

```sh
node --test
```

The extension's end-to-end check needs `bash`, `curl` and `jq`, and is skipped without them.

The tests for `demo/` need an install and are run separately:

```sh
cd demo && npm install && npm test
```

## Licence

[MIT](LICENSE)

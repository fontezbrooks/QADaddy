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

[extension/README.md](extension/README.md) is the full reference: every panel control, what the script contains, and the rules for finding links.

## What it handles

- `fetch` and XHR calls to the origins you choose, in the order they happened.
- Ids passed from one call to the next in a URL path, a query parameter or a JSON body. UUIDs, numbers with 6 or more digits and opaque tokens are matched.
- Secret headers (`Authorization`, `Cookie`, and `X-...` headers named like a token or key). They are left out of the script and read from environment variables.
- More than one origin in one chain.
- Values no earlier response returned. The panel marks them in red, so you know the replay would reuse an old record.

## What it doesn't handle yet

- Request headers are not correlated. A CSRF token returned by one call and sent as a header on the next is replayed with its recorded value.
- Tokens inside a request body or a query string are not redacted. Check the script before sharing it.
- Cookies set by the server during the chain are not carried between steps. HttpOnly cookies may not appear in the recording at all.
- Values typed by the user (names, titles) are replayed as recorded. A field that must be unique will fail on the second run.
- No support for multipart uploads, WebSockets, or values that change on every run (nonces, timestamps).
- Response bodies that are not JSON are not searched.
- A replay creates real data. Point `BASE_URL` at a sandbox.

## The demo site

A small site to record against. You create assets (clocks, IP streams, videos), create rooms, and add assets to rooms. Every action is a JSON API call and the server makes every id, so later calls must reuse ids from earlier ones.

```sh
node server.mjs
```

Open http://localhost:3000. Needs Node 20 or newer and has no dependencies. Settings, the API tables and a `curl` example are in [docs/demo-api.md](docs/demo-api.md).

## Repo layout

- `extension/`: the Chrome extension. `lib/` holds the pure logic (filtering, link detection, script writing); `panel.js` is the only code that calls `chrome.*`.
- `server.mjs`, `public/index.html`: the demo site.
- `test/`: the demo site's API tests. The extension's tests are in `extension/test/`.
- `docs/`: the demo API reference and the screenshot above.

## Tests

No dependencies. From the repo root, this runs the demo site's tests and the extension's tests:

```sh
node --test
```

The extension's end-to-end check needs `bash`, `curl` and `jq`, and is skipped without them.

## Licence

[MIT](LICENSE)

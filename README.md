# Assets and Rooms demo

A small site for testing the network chain recorder extension. You create assets (clocks, IP streams, videos), create rooms, and add assets to rooms. Every action in the page is a JSON API call, and the server generates every id, so later calls must reuse ids returned by earlier ones.

## Run it

Needs Node 20 or newer. There are no dependencies to install.

```sh
node server.mjs
```

Open http://localhost:3000.

| Setting | Default | Change with |
|---|---|---|
| Port | `3000` | `PORT=4000 node server.mjs` |
| Data file | `data.json` next to `server.mjs` | `DATA_FILE=/tmp/demo.json node server.mjs` |

Data is kept in memory and saved to the data file after every change, so it survives a restart. Delete `data.json` to start empty. The server listens on `127.0.0.1` only.

## Tests

```sh
node --test
```

## API

Every `/api` call needs the header `Authorization: Bearer demo-token`. The token is fixed and is not a secret; it exists so a recorded chain has an auth header to carry. There is no cookie session.

Success responses are `{ "data": ... }`. Errors are `{ "error": "message" }` with a 4xx status.

| Method | Path | Body | Success |
|---|---|---|---|
| GET | `/api/assets` (optional `?type=clock`) | | 200, list of assets |
| POST | `/api/assets` | see below | 201, the asset |
| GET | `/api/assets/:assetId` | | 200, the asset |
| DELETE | `/api/assets/:assetId` | | 200, `{ id }`. Also removes it from every room |
| GET | `/api/rooms` | | 200, list of rooms |
| POST | `/api/rooms` | `{ "name" }` | 201, the room |
| GET | `/api/rooms/:roomId` | | 200, the room |
| DELETE | `/api/rooms/:roomId` | | 200, `{ id }`. Assets are kept |
| GET | `/api/rooms/:roomId/assets` | | 200, the full assets in the room |
| POST | `/api/rooms/:roomId/assets` | `{ "assetId" }` | 201, the updated room |
| DELETE | `/api/rooms/:roomId/assets/:assetId` | | 200, the updated room |

Asset bodies, by `type`:

| Type | Fields |
|---|---|
| `clock` | `name`, `timezone` (IANA name, e.g. `America/Chicago`) |
| `ip_stream` | `name`, `url` (`http`, `https`, `rtsp` or `rtmp`) |
| `video` | `name`, `url`, optional `durationSeconds` (positive number) |

A room looks like `{ "id", "name", "assetIds": [], "createdAt" }`. One asset can be in many rooms.

Errors:

| Status | When |
|---|---|
| 400 | Invalid JSON, a missing or invalid field, or an unknown `type` |
| 401 | Missing or wrong token |
| 404 | Unknown asset id, room id or route, or removing an asset that is not in the room |
| 405 | Method not supported on that path |
| 409 | The asset is already in the room |
| 413 | Body larger than 100 KB |

## Example chain

The third call uses the ids returned by the first two. Needs `jq`.

```sh
BASE=http://localhost:3000
AUTH='Authorization: Bearer demo-token'
JSON='Content-Type: application/json'

ASSET_ID=$(curl -s -X POST "$BASE/api/assets" -H "$AUTH" -H "$JSON" \
  -d '{"type":"ip_stream","name":"Door camera","url":"rtsp://10.0.0.5/stream1"}' | jq -r .data.id)

ROOM_ID=$(curl -s -X POST "$BASE/api/rooms" -H "$AUTH" -H "$JSON" \
  -d '{"name":"Boardroom"}' | jq -r .data.id)

curl -s -X POST "$BASE/api/rooms/$ROOM_ID/assets" -H "$AUTH" -H "$JSON" \
  -d "{\"assetId\":\"$ASSET_ID\"}" | jq
```

## Files

- `server.mjs`: the HTTP server, API and storage
- `public/index.html`: the page (HTML, CSS and JS in one file)
- `test/api.test.mjs`: API tests

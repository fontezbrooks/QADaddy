# Assets and Rooms demo (Next.js)

The demo site for the Network Chain Recorder, rebuilt to behave like a real web app: you sign in with an email and a password, the session is an HttpOnly cookie, every write needs the session's CSRF token in a header, and every asset and room belongs to the user who made it.

It is a Next.js app (App Router, TypeScript) with SQLite through Drizzle and sign-in through Better Auth.

## Run it

Needs Node 22 or newer.

```sh
cd demo
npm install
cp .env.example .env.local
```

Open `.env.local` and set `BETTER_AUTH_SECRET` to a random value (`openssl rand -base64 32` prints one). Then:

```sh
npm run dev
```

Open http://localhost:3000 and sign in as the demo user:

| Email | Password |
|---|---|
| `demo@example.com` | `demo-password` |

These are local test credentials, not secrets. The demo user is created the first time the server starts. You can also create your own account from the sign-in page.

| Setting | Default | Change with |
|---|---|---|
| Port | `3000` | `npm run dev -- -p 4000`, and set `BETTER_AUTH_URL=http://localhost:4000` |
| Database file | `demo.db` in this folder | `DATABASE_FILE=/tmp/demo.db` in `.env.local` |
| Cookie-signing secret | none; required for `npm start` | `BETTER_AUTH_SECRET` in `.env.local` |
| CSRF token check | on | `CSRF_CHECK=off` in the server's environment turns it off. For tests only |

The tables are created when the server first opens the database. Delete `demo.db` to start empty. The server listens on `127.0.0.1` only. Use `localhost`, not `127.0.0.1`, in the browser: sign-in is refused from any origin other than `BETTER_AUTH_URL`.

`npm run build` then `npm start` runs the production build. It stops at startup if the secret is missing or the database file cannot be opened.

## Tests

```sh
npm test
```

This builds the app once, starts it with `next start` on a free port with a temporary database, and runs 45 tests over HTTP: the API tests (`tests/api.spec.mjs`) and the replay (`tests/replay.spec.mjs`). Set `SKIP_BUILD=1` to reuse the last build. The tests are in `tests/` (not `test/`) so that `node --test` at the repo root, which needs no install, does not pick them up.

The replay takes two recordings in `../extension/test/fixtures/`, generates the bash and TypeScript scripts with the extension's own code, and runs them against this site. It needs `bash`, `curl` and `jq`.

- `demo-csrf-chain.har.json` is a recording of the site as it is now. Its three writes run twice when the script is given a session cookie in `COOKIE` and that session's CSRF token in `X_CSRF_TOKEN`. With no token, another session's token or the recorded one, the script stops with a 403. Its whole chain, sign-in included, stops at the first write with a 403: the script's sign-in starts a new session, and the recorder cannot yet take the new token from the `GET /api/csrf` response.
- `demo-signin-chain.har.json` was recorded before the site asked for a CSRF token, so its requests have none. It is replayed against a server started with `CSRF_CHECK=off`. The whole chain, sign-in included, runs with only `PASSWORD` set. The three writes alone, as if recording had started after the sign-in, run with a session cookie passed in `COOKIE`. This keeps the test of the script's own sign-in until the recorder links headers.

### Re-record the fixture

After a change to the page or the API, record the fixture again:

```sh
npx playwright-core install chromium   # once
npm run build
npm run record
```

`tests/record-fixture.mjs` writes `demo-csrf-chain.har.json`. It starts the site on an empty temporary database, opens Chromium with `../extension` loaded and DevTools open, and uses the page: sign in as the demo user, create a clock, create a room, add the clock to the room. The page asks for its CSRF token before the first write, so that call is recorded too. `demo-signin-chain.har.json` is not written again: the page can no longer make a recording without the token. The extension's own DevTools page collects the requests with the same `chrome.devtools.network` calls as the panel. A browser window opens while it runs. To use a Chromium you already have, set `CHROMIUM` to its executable; it must be a build that accepts `--load-extension`, which branded Chrome no longer does.

What is written:

- every `fetch`/XHR entry with its response body, and one document, one script and one stylesheet without theirs, as noise
- `http://localhost:3000` in place of the address the site ran on
- the session cookie and the CSRF token of the recording, which open nothing: the script signs that session out and checks it is refused before it writes the file, the database is deleted, and both were made with a secret only the tests use

Then run `node --test` at the repo root and `npm test` here.

## Sign-in

Better Auth serves these under `/api/auth`. Bodies and responses are JSON.

| Method | Path | Body | Success |
|---|---|---|---|
| POST | `/api/auth/sign-in/email` | `{ "email", "password" }` | 200, sets the session cookie |
| POST | `/api/auth/sign-up/email` | `{ "name", "email", "password" }` (password of 8 or more characters) | 200, sets the session cookie |
| POST | `/api/auth/sign-out` | `{}` | 200, ends the session |
| GET | `/api/auth/get-session` | | 200, the session and user, or `null` |

The cookie is `better-auth.session_token`, HttpOnly and `SameSite=Lax`. A POST needs an `Origin` header that matches `BETTER_AUTH_URL`; browsers send it for you. A wrong password is a 401. In the production build Better Auth allows 3 sign-in attempts per 10 seconds from one address, then answers 429. `AUTH_RATE_LIMIT=off` in the server's environment turns the limit off; the replay test sets it.

After a successful sign-in the page moves to `/` with a client-side navigation, not a page load. Chrome does not give a DevTools extension a request that finishes while the page unloads, so with a page load the recorder would never see the sign-in call.

## CSRF token

A write (POST or DELETE; PUT and PATCH too, if a route ever has them) to the API below needs the CSRF token of your session in the `X-CSRF-Token` header. Reads do not.

| Method | Path | Success |
|---|---|---|
| GET | `/api/csrf` | 200, `{ "data": { "csrfToken": "..." } }`. Needs the session cookie |

The token belongs to one session. It is the same every time that session asks, and it ends with the session: after you sign out and in again the old token is stale, and a token from another session, your own or someone else's, is never accepted. A write without the token, or with a wrong one, is a 403 and changes nothing. The page asks for the token before its first write and sends it on every write after that.

The server does not store the token. It is an HMAC of the session's own token under `BETTER_AUTH_SECRET`, and the header is compared with it in constant time. Better Auth's routes under `/api/auth` do not take this token; they check the `Origin` header instead.

Try it, signed in with a cookie jar as in the [example chain](#example-chain):

```sh
curl -s -b "$JAR" -X POST "$BASE/api/rooms" -H "$JSON" -d '{"name":"No token"}'
# 403 {"error":"Send this session's CSRF token in the X-CSRF-Token header. GET /api/csrf returns it."}

CSRF=$(curl -s -b "$JAR" "$BASE/api/csrf" | jq -r .data.csrfToken)
curl -s -b "$JAR" -X POST "$BASE/api/rooms" -H "$JSON" -H "X-CSRF-Token: $CSRF" -d '{"name":"With token"}'
# 201
```

A script the recorder writes from this site reads the token from the `X_CSRF_TOKEN` environment variable. It does not yet take it from the `GET /api/csrf` response. So a replayed write works only with a session you signed in yourself: pass that session's cookie in `COOKIE` and its token in `X_CSRF_TOKEN`. The [root README's quick start](../README.md#quick-start-record-copy-run) shows where to copy them from.

## API

Every call below needs the session cookie. Without it the answer is 401. Every POST and DELETE also needs the CSRF token in `X-CSRF-Token`. Without it the answer is 403.

Success responses are `{ "data": ... }`. Errors are `{ "error": "message" }` with a 4xx status.

| Method | Path | Body | Success |
|---|---|---|---|
| GET | `/api/assets` (optional `?type=clock`) | | 200, list of your assets |
| POST | `/api/assets` | see below | 201, the asset |
| GET | `/api/assets/:assetId` | | 200, the asset |
| DELETE | `/api/assets/:assetId` | | 200, `{ id }`. Also removes it from every room |
| GET | `/api/rooms` | | 200, list of your rooms |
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

A room looks like `{ "id", "name", "assetIds": [], "createdAt" }`. One asset can be in many rooms. Ids are UUIDs made by the server.

Errors:

| Status | When |
|---|---|
| 400 | Invalid JSON, a missing or invalid field, or an unknown `type` |
| 401 | No session cookie, or one that is not valid |
| 403 | A write without the `X-CSRF-Token` header, or with a token that is not this session's |
| 404 | Unknown asset id, room id or route; an asset or room that belongs to another user; or removing an asset that is not in the room |
| 405 | Method not supported on that path (no JSON body) |
| 409 | The asset is already in the room |
| 413 | Body larger than 100 KB |

## Example chain

Sign in, keep the cookie in a jar, ask for the CSRF token, then make the three writes. Needs `jq`.

```sh
BASE=http://localhost:3000
JSON='Content-Type: application/json'
JAR=$(mktemp)

curl -s -c "$JAR" -X POST "$BASE/api/auth/sign-in/email" -H "$JSON" -H "Origin: $BASE" \
  -d '{"email":"demo@example.com","password":"demo-password"}' > /dev/null

CSRF=$(curl -s -b "$JAR" "$BASE/api/csrf" | jq -r .data.csrfToken)

ASSET_ID=$(curl -s -b "$JAR" -X POST "$BASE/api/assets" -H "$JSON" -H "X-CSRF-Token: $CSRF" \
  -d '{"type":"ip_stream","name":"Door camera","url":"rtsp://10.0.0.5/stream1"}' | jq -r .data.id)

ROOM_ID=$(curl -s -b "$JAR" -X POST "$BASE/api/rooms" -H "$JSON" -H "X-CSRF-Token: $CSRF" \
  -d '{"name":"Boardroom"}' | jq -r .data.id)

curl -s -b "$JAR" -X POST "$BASE/api/rooms/$ROOM_ID/assets" -H "$JSON" -H "X-CSRF-Token: $CSRF" \
  -d "{\"assetId\":\"$ASSET_ID\"}" | jq
```

## Not here yet

The refactor spec adds these in later steps: API keys, sharing a room (a second id hop), a Server Action path, and GitHub sign-in.

## Files

- `app/page.tsx`, `app/dashboard.tsx`: the page, shown only with a session
- `app/sign-in/page.tsx`: sign in or create an account
- `app/api/auth/[...all]/route.ts`: Better Auth's endpoints
- `app/api/assets/`, `app/api/rooms/`: the JSON route handlers
- `app/api/csrf/route.ts`: returns the session's CSRF token
- `lib/http.ts`: session check, CSRF token check, JSON bodies and the `{ data }` / `{ error }` envelope
- `lib/store.ts`: the queries, each limited to the signed-in user
- `lib/validation.ts`: input checks
- `lib/schema.ts`, `lib/db.ts`, `drizzle/`: tables, the connection and the SQL migrations. After changing `lib/schema.ts`, run `npm run db:generate`
- `lib/auth.ts`, `instrumentation.ts`: Better Auth setup and the demo user, seeded at startup
- `tests/api.spec.mjs`: the API tests
- `tests/replay.spec.mjs`: runs the scripts generated from the recorded fixtures against this site
- `tests/site.mjs`: builds and starts the site for the tests
- `tests/record-fixture.mjs`: records the fixture (`npm run record`)

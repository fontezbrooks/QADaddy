# Assets and Rooms demo (Next.js)

The demo site for the Network Chain Recorder, rebuilt to behave like a real web app: you sign in with an email and a password, the session is an HttpOnly cookie, and every asset and room belongs to the user who made it.

It is a Next.js app (App Router, TypeScript) with SQLite through Drizzle and sign-in through Better Auth. The older demo (`server.mjs` at the repo root) is still there and the extension's tests still use it.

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

The tables are created when the server first opens the database. Delete `demo.db` to start empty. The server listens on `127.0.0.1` only. Use `localhost`, not `127.0.0.1`, in the browser: sign-in is refused from any origin other than `BETTER_AUTH_URL`.

`npm run build` then `npm start` runs the production build. It stops at startup if the secret is missing or the database file cannot be opened.

## Tests

```sh
npm test
```

This builds the app, starts it with `next start` on a free port with a temporary database, and runs 20 tests over HTTP. Set `SKIP_BUILD=1` to reuse the last build. The tests are in `tests/` (not `test/`) so that `node --test` at the repo root, which needs no install, does not pick them up.

## Sign-in

Better Auth serves these under `/api/auth`. Bodies and responses are JSON.

| Method | Path | Body | Success |
|---|---|---|---|
| POST | `/api/auth/sign-in/email` | `{ "email", "password" }` | 200, sets the session cookie |
| POST | `/api/auth/sign-up/email` | `{ "name", "email", "password" }` (password of 8 or more characters) | 200, sets the session cookie |
| POST | `/api/auth/sign-out` | `{}` | 200, ends the session |
| GET | `/api/auth/get-session` | | 200, the session and user, or `null` |

The cookie is `better-auth.session_token`, HttpOnly and `SameSite=Lax`. A POST needs an `Origin` header that matches `BETTER_AUTH_URL`; browsers send it for you. A wrong password is a 401. In the production build Better Auth allows 3 sign-in attempts per 10 seconds from one address, then answers 429.

## API

Every call below needs the session cookie. Without it the answer is 401.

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
| 404 | Unknown asset id, room id or route; an asset or room that belongs to another user; or removing an asset that is not in the room |
| 405 | Method not supported on that path (no JSON body) |
| 409 | The asset is already in the room |
| 413 | Body larger than 100 KB |

## Example chain

Sign in, keep the cookie in a jar, then run the same three calls as the old demo. Needs `jq`.

```sh
BASE=http://localhost:3000
JSON='Content-Type: application/json'
JAR=$(mktemp)

curl -s -c "$JAR" -X POST "$BASE/api/auth/sign-in/email" -H "$JSON" -H "Origin: $BASE" \
  -d '{"email":"demo@example.com","password":"demo-password"}' > /dev/null

ASSET_ID=$(curl -s -b "$JAR" -X POST "$BASE/api/assets" -H "$JSON" \
  -d '{"type":"ip_stream","name":"Door camera","url":"rtsp://10.0.0.5/stream1"}' | jq -r .data.id)

ROOM_ID=$(curl -s -b "$JAR" -X POST "$BASE/api/rooms" -H "$JSON" \
  -d '{"name":"Boardroom"}' | jq -r .data.id)

curl -s -b "$JAR" -X POST "$BASE/api/rooms/$ROOM_ID/assets" -H "$JSON" \
  -d "{\"assetId\":\"$ASSET_ID\"}" | jq
```

## Not here yet

The refactor spec adds these in later steps: a CSRF token header, API keys, sharing a room (a second id hop), a Server Action path, and GitHub sign-in.

## Files

- `app/page.tsx`, `app/dashboard.tsx`: the page, shown only with a session
- `app/sign-in/page.tsx`: sign in or create an account
- `app/api/auth/[...all]/route.ts`: Better Auth's endpoints
- `app/api/assets/`, `app/api/rooms/`: the JSON route handlers
- `lib/http.ts`: session check, JSON bodies and the `{ data }` / `{ error }` envelope
- `lib/store.ts`: the queries, each limited to the signed-in user
- `lib/validation.ts`: input checks
- `lib/schema.ts`, `lib/db.ts`, `drizzle/`: tables, the connection and the SQL migrations. After changing `lib/schema.ts`, run `npm run db:generate`
- `lib/auth.ts`, `instrumentation.ts`: Better Auth setup and the demo user, seeded at startup
- `tests/api.spec.mjs`: the tests

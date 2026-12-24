# Assets and Rooms demo (Next.js)

The demo site for QADaddy, rebuilt to behave like a real web app: you sign in with an email and a password, the session is an HttpOnly cookie, every write needs the session's CSRF token in a header, and every asset and room belongs to the user who made it. A signed-in user can also make an API key and call the API with the key alone, and can share a room with another user through an invite. One action, renaming a room, is a Next.js Server Action and not a JSON API call.

It is a Next.js app (App Router, TypeScript) with SQLite through Drizzle, and sign-in and API keys through Better Auth.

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

| Email              | Password        |
| ------------------ | --------------- |
| `demo@example.com` | `demo-password` |

These are local test credentials, not secrets. The demo user is created the first time the server starts. You can also create your own account from the sign-in page.

| Setting | Default | Change with |
| --- | --- | --- |
| Port | `3000` | `npm run dev -- -p 4000`, and set `BETTER_AUTH_URL=http://localhost:4000` |
| Database file | `demo.db` in this folder | `DATABASE_FILE=/tmp/demo.db` in `.env.local` |
| Cookie-signing secret | none; required for `npm start` | `BETTER_AUTH_SECRET` in `.env.local` |

The tables are created when the server first opens the database. Delete `demo.db` to start empty. The server listens on `127.0.0.1` only. Use `localhost`, not `127.0.0.1`, in the browser: sign-in is refused from any origin other than `BETTER_AUTH_URL`.

`npm run build` then `npm start` runs the production build. It stops at startup if the secret is missing or the database file cannot be opened.

## Tests

The tests use the extension and the command line tool as they are built, and build them first. So run `npm ci` in the root of the repo once, with Node 22.18 or newer. Then, in this folder:

```sh
npm test
```

This also checks the types of the tests, builds the app once, starts it with `next start` on a free port with a temporary database, and runs 466 tests: over HTTP the API tests (`tests/api*.spec.ts`), the Server Action tests (`tests/actions.spec.ts`), the replay (`tests/replay*.spec.ts`), the replay against a session cookie that changes (`tests/rotation.spec.ts`), the replay as a Playwright test (`tests/playwright*.spec.ts`), the command line tool (`tests/cli.spec.ts`), the 10 of the file for an AI tool (`tests/cli-failure.spec.ts`), the 13 of running each recording twice (`tests/cli-twice.spec.ts`), the 3 of the load test from the command line (`tests/cli-load-test.spec.ts`), the 3 of the workflow for GitHub (`tests/cli-ci.spec.ts`), the 18 of the clean-up after a run (`tests/cli-clean-up.spec.ts`) and the 15 of the refusal test (`tests/refusals*.spec.ts`), and in a browser the 2 of the page itself (`tests/dashboard.spec.ts`), the 60 tests of the extension's panel (`tests/panel*.spec.ts`), the 25 of recording clicks (`tests/clicks*.spec.ts`), the 33 of presses that give no usable click (`tests/presses.spec.ts`), the 49 of finding an element again (`tests/locators.spec.ts`), the 54 of the written browser test (`tests/browser*.spec.ts` and `tests/timing.spec.ts`) the 6 of that test from the command line (`tests/cli-browser.spec.ts`), the 5 of the mocks for a page test (`tests/mocks.spec.ts`) and the 19 of its check for accessibility problems with the real axe (`tests/accessibility*.spec.ts`). The tests in a browser need a Chromium (`npx playwright-core install chromium`, or set `CHROMIUM` to one you have) and are skipped without it; any Chromium will do, headless. Set `SKIP_BUILD=1` to reuse the last build. `npm test` at the repo root does not run these tests.

The replay takes the recordings in `../extension/test/fixtures/`, generates the bash and TypeScript scripts with the extension's own code, and runs them against this site. It needs `bash`, `curl` and `jq`.

`demo-csrf-chain.har.json` is the chain with the session cookie and the CSRF token:

- The whole chain, sign-in included, runs twice with only `QADADDY_PASSWORD` set. The script keeps the session cookie its sign-in sets and takes the CSRF token from its own `GET /api/csrf` call. A wrong password, a wrong address and the sign-in rate limit each stop it with the server's message.
- Without the sign-in, as if recording had started after it, the chain runs twice with a session cookie passed in `QADADDY_COOKIE`, and stops with a 401 once that session is signed out.
- The three writes alone, as if the token call had not been recorded, run twice when the script is given `QADADDY_COOKIE` and that session's token in `QADADDY_X_CSRF_TOKEN`. With no token, another session's token or the recorded one, the script stops with a 403.

`demo-api-key-chain.har.json` is the chain with an API key: sign in, create a key, then make the three writes with the key and no cookie.

- The whole chain runs twice with only `QADADDY_PASSWORD` set. Each run creates its own key and sends it on the calls that follow. The script holds no key, and it prints neither the key nor the response that returned it.
- The calls made with the key alone, as if recording had started after the key was created, run twice with a key passed in `QADADDY_X_API_KEY` and nothing else: no sign-in, no cookie jar, no CSRF token. Without `QADADDY_X_API_KEY` the script asks for it. With a revoked key, an unknown key or the recorded key it stops with a 401.

`demo-share-chain.har.json` is the chain that shares a room, with the session cookie and the CSRF token. It goes four ids deep: the clock's id and the room's id as before, then an invite whose id comes from a call that needed the room's id, then two calls that need the room's id and the invite's id.

- The chain up to the read of the invite runs twice with only `QADADDY_PASSWORD` set. Each run leaves one new invite in the room it has just made, and no run reuses an id of the recording or of the other run.
- The whole chain, revoke included, runs twice. Each run revokes its own invite.
- With the link for the invite's id taken out, the script sends the recorded id and stops with a 404. So the two runs above pass only because the id was linked.

`demo-action-chain.har.json` is the chain with a Server Action in the middle: sign in, create a clock, create a room, rename the room, add the clock to the room. The rename cannot be replayed (see [Renaming a room](#renaming-a-room-a-server-action)).

- The whole chain runs twice with only `QADADDY_PASSWORD` set. The scripts leave the rename out and send the JSON calls before and after it. Each run makes its own clock and room and adds the one to the other, and the room keeps the name it was created with, because nothing renamed it.
- While it runs, each script says on stderr which steps it left out: the rename and the two page fetches after the sign-in.

`tests/playwright.spec.ts` takes the same four recordings, writes the Playwright test of each into a small Playwright project, and starts it with the command the panel shows. It needs no browser.

- Each chain runs twice and leaves new records with new ids each time: the whole chain, also on a site that replaces the session cookie part-way, the chain with only `QADADDY_COOKIE`, both API key chains, the share chain and the chain around the Server Action.
- Against a small server of its own it checks that a run that fails (a refused request, another status, no answer, the time limit) names the step and prints and writes no password, key, token or cookie, and that every kind of body arrives as it was recorded.
- The generated files pass a strict `tsc`.

`tests/refusals.spec.ts` writes the refusal test of the CSRF, the API key and the share recording and runs it with the command line tool, with two accounts that it makes itself. It needs no browser.

- The three chains run twice on one database. Every call that must be refused is refused.
- Four broken versions of the site, one fault each: the sign-in is not checked, the CSRF token is not checked, a room can be read by another user, a room can be changed by another user. The run names the right step each time. The faults are in a proxy in front of the site (`brokenSite` in `tests/proxy.ts`). **The site itself has none of them.**
- What a run prints and writes, the HTML report too, holds no password, cookie, token or key.

`demo-signin-chain.har.json`, next to them, was recorded before the site asked for a CSRF token. The site refuses its writes now, so it is not replayed; the extension's unit tests still read it.

### Re-record the fixtures

After a change to the page or the API, record the fixtures again:

```sh
npx playwright-core install chromium   # once
npm run build             # this site; `npm run record` builds the extension
npm run record            # demo-api-key-chain.har.json
npm run record -- csrf    # demo-csrf-chain.har.json
npm run record -- share   # demo-share-chain.har.json
npm run record -- action  # demo-action-chain.har.json
```

`tests/record-fixture.ts` starts the site on an empty temporary database, opens Chromium with `../dist/extension` loaded and DevTools open, and uses the page.

- `csrf`: sign in as the demo user, create a clock, create a room, add the clock to the room. The page asks for its CSRF token before the first write, so that call is recorded too.
- `share`: the `csrf` chain, then open **Share this room**, create an invite, check it and revoke it.
- `action`: sign in, create a clock, create a room, open **Rename this room** and rename it (a Server Action), then add the clock to the room.
- `api-key` (the default): sign in, open **Settings: API keys**, create a key, tick **Use this key**, then the same three writes. From the tick on, the page sends the key in `X-Api-Key` and no cookie.

`demo-signin-chain.har.json` is not written again: the page can no longer make a recording without the token. The extension's own DevTools page collects the requests with the same `chrome.devtools.network` calls as the panel. A browser window opens while it runs. To use a Chromium you already have, set `CHROMIUM` to its executable; it must be a build that accepts `--load-extension`, which branded Chrome no longer does.

What is written:

- every `fetch`/XHR entry with its response body, and one document, one script and one stylesheet without theirs, as noise
- `http://localhost:3000` in place of the address the site ran on
- the session cookie, the CSRF token and the API key of the recording, which open nothing: the script revokes the key, signs that session out and checks both are refused before it writes the file, the database is deleted, and the cookie and the token were made with a secret only the tests use

Then run `npm test` at the repo root and here.

## Sign-in

Better Auth serves these under `/api/auth`. Bodies and responses are JSON.

| Method | Path | Body | Success |
| --- | --- | --- | --- |
| POST | `/api/auth/sign-in/email` | `{ "email", "password" }` | 200, sets the session cookie |
| POST | `/api/auth/sign-up/email` | `{ "name", "email", "password" }` (password of 8 or more characters) | 200, sets the session cookie |
| POST | `/api/auth/sign-out` | `{}` | 200, ends the session |
| GET | `/api/auth/get-session` |  | 200, the session and user, or `null` |

The cookie is `better-auth.session_token`, HttpOnly and `SameSite=Lax`. A POST needs an `Origin` header that matches `BETTER_AUTH_URL`; browsers send it for you. A wrong password is a 401. In the production build Better Auth allows 3 sign-in attempts per 10 seconds from one address, then answers 429. `AUTH_RATE_LIMIT=off` in the server's environment turns the limit off; the replay test sets it.

`AUTH_ROTATE_SESSION=on` in the server's environment is a second setting for tests, off by default: `GET /api/csrf` then answers with a new session (a `Set-Cookie` with a new value, and that session's token) and deletes the one that asked, so the old cookie gets 401. `tests/rotation.spec.ts` sets it.

`DEMO_EXTRA_FORM=1` in the server's environment, or `?extra-form=1` on the address, is a third: `/form-sign-in` then has a newsletter form above the sign-in form, with a hidden `form_token` that the sign-in refuses, as a site that adds a form later. A script recorded without it must still send the token of the sign-in form.

After a successful sign-in the page moves to `/` with a client-side navigation, not a page load. Chrome does not give a DevTools extension a request that finishes while the page unloads, so with a page load the recorder would never see the sign-in call.

## CSRF token

A write (POST or DELETE; PUT and PATCH too, if a route ever has them) to the API below needs the CSRF token of your session in the `X-CSRF-Token` header. Reads do not.

| Method | Path | Success |
| --- | --- | --- |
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

A script the recorder writes from this site takes the token from its own `GET /api/csrf` call, so it needs nothing but `QADADDY_PASSWORD`. Only when that call is not in the recording does it read the token from the `QADADDY_X_CSRF_TOKEN` environment variable.

## API keys

An API key stands in for the sign-in. Send it in the `X-Api-Key` header of any call in the [API](#api) below, with no cookie and no CSRF token. It reaches the data of the user who made it, and nothing else.

On the page, open **Settings: API keys**. **Create key** shows the key once; the server keeps only a hash of it. **Use this key** makes the page send the key, and no cookie, on its calls to the API, so you can record a chain that uses a key. **Revoke** deletes a key at once.

Better Auth's API key plugin (`@better-auth/api-key`) serves the calls that manage keys. They take the session cookie, never a key, and like the other routes under `/api/auth` they answer without the `{ "data" }` envelope:

| Method | Path | Body | Success |
| --- | --- | --- | --- |
| POST | `/api/auth/api-key/create` | `{ "name" }` (optional, up to 32 characters) | 200, the key's record with the key itself in `key`. Only this answer holds it |
| GET | `/api/auth/api-key/list` |  | 200, `{ "apiKeys": [...], "total" }`, your keys without `key` |
| POST | `/api/auth/api-key/delete` | `{ "keyId" }` | 200, `{ "success": true }`. 404 for a key that is not yours |

### A key and the CSRF token

A request that sends `X-Api-Key` is decided by the key alone.

- A good key: the request is its owner's. No CSRF token is asked for, on writes too. A cookie sent next to the key is not looked at.
- A key that is unknown, revoked or empty: 401, also when a good cookie is sent next to it.
- No `X-Api-Key` header: the session cookie decides, and a write needs that session's CSRF token, as before.

The CSRF token is there because a browser sends the cookie by itself, so a page on another site can make it send a write the user never asked for. A key is not sent by itself. A page on another site does not have the user's key, and with a key of its own it only reaches its own data, because the cookie is ignored when a key is sent. So there is no session to forge, and nothing for a token to protect. `GET /api/csrf` with a key answers 400: a key has no token.

A script the recorder writes sends its cookie jar on every step. That is why a good key must win over the cookie: in a recording that signs in, creates a key and then writes with it, those writes arrive with both, and with no token.

### What a key looks like

A key is 64 hex characters. The plugin's own default is 64 letters with no digit, and the recorder would not link such a key: it passes a value from a response to a later request only when the value looks like an id, which for a token means 12 or more characters from `A-Z a-z 0-9 _ . -` with at least one letter and one digit. A key with `+` or `/` in it (plain base64) would not link either. `lib/auth.ts` sets the generator. A key that does not link is not lost: the script then reads it from `QADADDY_X_API_KEY`.

The recorder looks for the key in JSON response bodies only, not in response headers. The key comes back in the body of `POST /api/auth/api-key/create`, so a recording that includes that call needs no `QADADDY_X_API_KEY`.

The plugin's limit of 10 requests a day for one key is turned off.

Try it, signed in with a cookie jar as in the [example chain](#example-chain):

```sh
KEY=$(curl -s -b "$JAR" -X POST "$BASE/api/auth/api-key/create" -H "$JSON" -H "Origin: $BASE" \
  -d '{"name":"From curl"}' | jq -r .key)

curl -s -X POST "$BASE/api/rooms" -H "$JSON" -H "X-Api-Key: $KEY" -d '{"name":"Made with a key"}'
# 201, with no cookie and no CSRF token

curl -s "$BASE/api/rooms" -H "X-Api-Key: not-a-key"
# 401 {"error":"The API key in X-Api-Key is unknown or revoked."}
```

## Sharing a room

The owner of a room makes an invite to it. An invite has its own id. Another signed-in user who is given the room's id and the invite's id accepts it, and from then on can read that room and the assets in it. That user is a guest: the room is not in their own list, and they cannot change it, add to it or see its invites.

On the page, open **Share this room** in a room's card. **Create invite** makes one, **Check** reads it again by its id and shows whether it was accepted, and **Revoke** deletes it. The page has no control for accepting an invite: that is a call for the other user, and it is in the API only.

| Method | Path | Success |
| --- | --- | --- |
| GET | `/api/rooms/:roomId/invites` | 200, list of the room's invites |
| POST | `/api/rooms/:roomId/invites` (no body) | 201, the invite |
| GET | `/api/rooms/:roomId/invites/:inviteId` | 200, the invite |
| DELETE | `/api/rooms/:roomId/invites/:inviteId` | 200, `{ id }`. Also ends the access of the user who accepted it |
| POST | `/api/rooms/:roomId/invites/:inviteId/accept` (no body) | 200, the invite. For a user who does not own the room |

An invite looks like `{ "id", "roomId", "acceptedAt", "createdAt" }`. `acceptedAt` is `null` until a user accepts it. The first four calls are for the room's owner; for anyone else they are a 404, as the room is. An invite is found under its own room only.

An invite is accepted once: a second accept, by the same user or another, is a 409, and so is an accept by the owner. Knowing the two ids gives nothing until the invite is accepted. A revoked invite is gone: every call on it is a 404, and the guest's next read of the room is a 404 too. Deleting the room deletes its invites.

The calls take the session cookie with the CSRF token, or an API key, like the rest of the API.

One recorded chain has one session, so the recorded chain is the owner's side: create, read by id, revoke. The accept by a second user is in the API tests.

Try it, signed in with a cookie jar and with `ROOM_ID` set as in the [example chain](#example-chain):

```sh
INVITE_ID=$(curl -s -b "$JAR" -X POST "$BASE/api/rooms/$ROOM_ID/invites" -H "X-CSRF-Token: $CSRF" | jq -r .data.id)

curl -s -b "$JAR" "$BASE/api/rooms/$ROOM_ID/invites/$INVITE_ID" | jq
# 200, "acceptedAt": null

curl -s -b "$JAR" -X DELETE "$BASE/api/rooms/$ROOM_ID/invites/$INVITE_ID" -H "X-CSRF-Token: $CSRF"
# 200; the same call again is a 404
```

## Renaming a room (a Server Action)

On the page, open **Rename this room** in a room's card, type a name and press **Rename room**. This is the one thing on the page that is not a JSON API call. The form calls `renameRoom` in `app/actions.ts`, a Next.js Server Action, and there is no `/api` route for it.

It is here because a script cannot replay it, and the recorder has to say so. What the browser sends, as recorded:

| Part | Recorded |
| --- | --- |
| Request | `POST /`, the page's own URL. Chrome reports it as a `fetch`, like a JSON call |
| `Next-Action` header | `60b8824684eafee0e3de6f1af24522fe52c038ae69`: the action's id, 42 hex characters, made by the build. Chrome records the name in lower case |
| Other headers | `Accept: text/x-component`, `Next-Router-State-Tree`, `Origin`, the session cookie. No `X-CSRF-Token` |
| Body | `multipart/form-data` in React's own encoding: a field `_1_name` with the new name, and a field `0` with `["<room id>","$K1"]` |
| Response | 200, `Content-Type: text/x-component`, two rows: `0:{"a":"$@1",...,"b":"<build id>"}` and `1:{"name":"Main boardroom"}` |

The id is different after every build, so a recorded one soon names nothing: the server then answers `409 Server Action unavailable.` and runs no action. The same body without the header is answered with `400 Invalid Server Action request.` The body and the response are formats private to React, with no promise that they stay as they are.

The action does its own checks, because it can be reached by a plain POST:

- It reads the session from the cookie. Without one it answers `{ "error": "Not signed in. ..." }`.
- It renames only a room of the signed-in user. For anyone else, a guest who accepted an invite included, the answer is `{ "error": "Room not found: ..." }`.
- The name is checked as `POST /api/rooms` checks it: a non-empty string of at most 100 characters, trimmed.
- It takes the session cookie only. An API key does not reach it, also while **Use this key** is ticked.
- It does not ask for the CSRF token of the JSON API. Next.js refuses a Server Action whose `Origin` header is not the site's own host, and the session cookie is `SameSite=Lax`.

On success it returns `{ "name" }`. The page then reloads its lists with `GET /api/assets` and `GET /api/rooms`, as after every action.

## API

Every call below, and every call under [Sharing a room](#sharing-a-room), needs the session cookie or an API key in `X-Api-Key`. Without either the answer is 401. With the cookie, every POST and DELETE also needs the CSRF token in `X-CSRF-Token`. Without it the answer is 403. With a key, no token is needed.

Success responses are `{ "data": ... }`. Errors are `{ "error": "message" }` with a 4xx status.

| Method | Path | Body | Success |
| --- | --- | --- | --- |
| GET | `/api/assets` (optional `?type=clock`) |  | 200, list of your assets |
| POST | `/api/assets` | see below | 201, the asset |
| GET | `/api/assets/:assetId` |  | 200, the asset |
| DELETE | `/api/assets/:assetId` |  | 200, `{ id }`. Also removes it from every room |
| GET | `/api/rooms` |  | 200, list of your rooms |
| POST | `/api/rooms` | `{ "name" }` | 201, the room |
| GET | `/api/rooms/:roomId` |  | 200, the room. Also for a guest |
| DELETE | `/api/rooms/:roomId` |  | 200, `{ id }`. Assets are kept |
| GET | `/api/rooms/:roomId/assets` |  | 200, the full assets in the room. Also for a guest |
| POST | `/api/rooms/:roomId/assets` | `{ "assetId" }` | 201, the updated room |
| DELETE | `/api/rooms/:roomId/assets/:assetId` |  | 200, the updated room |

Asset bodies, by `type`:

| Type        | Fields                                                      |
| ----------- | ----------------------------------------------------------- |
| `clock`     | `name`, `timezone` (IANA name, e.g. `America/Chicago`)      |
| `ip_stream` | `name`, `url` (`http`, `https`, `rtsp` or `rtmp`)           |
| `video`     | `name`, `url`, optional `durationSeconds` (positive number) |

A room looks like `{ "id", "name", "assetIds": [], "createdAt" }`. One asset can be in many rooms. Ids are UUIDs made by the server.

Errors:

| Status | When |
| --- | --- |
| 400 | Invalid JSON, a missing or invalid field, or an unknown `type` |
| 401 | No session cookie and no API key, a cookie that is not valid, or a key that is unknown or revoked |
| 403 | A write with the session cookie and without the `X-CSRF-Token` header, or with a token that is not this session's |
| 404 | Unknown asset id, room id, invite id or route; an asset or room that belongs to another user (a guest can read the room); an invite asked for under another room; or removing an asset that is not in the room |
| 405 | Method not supported on that path (no JSON body) |
| 409 | The asset is already in the room; the invite was already accepted; or the owner accepts an invite to their own room |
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

## Files

- `app/page.tsx`, `app/dashboard.tsx`: the page, shown only with a session
- `app/sign-in/page.tsx`: sign in or create an account
- `app/actions.ts`: the one Server Action, `renameRoom`
- `app/api/auth/[...all]/route.ts`: Better Auth's endpoints
- `app/api/assets/`, `app/api/rooms/`: the JSON route handlers. Invites are under `app/api/rooms/[id]/invites/`
- `app/api/csrf/route.ts`: returns the session's CSRF token
- `lib/http.ts`: API key or session check, CSRF token check, JSON bodies and the `{ data }` / `{ error }` envelope
- `lib/store.ts`: the queries, each limited to the signed-in user; a guest can read a room
- `lib/validation.ts`: input checks
- `lib/schema.ts`, `lib/db.ts`, `drizzle/`: tables, the connection and the SQL migrations. After changing `lib/schema.ts`, run `npm run db:generate`
- `lib/auth.ts`, `instrumentation.ts`: Better Auth setup with the API key plugin, and the demo user, seeded at startup
- `tests/api.spec.ts`, `tests/api-keys.spec.ts`, `tests/api-invites.spec.ts`: the API tests, with `tests/api-client.ts`
- `tests/actions.spec.ts`: the Server Action tests. They read the action's id from the build
- `tests/dashboard.spec.ts`: what the page itself asks the API, and in which order
- `tests/panel.spec.ts`, `tests/panel-files.spec.ts`: the extension's panel in a browser, fed with a recorded fixture
- `tests/clicks.spec.ts`, `tests/clicks-secrets.spec.ts`: recording clicks: the panel beside a page of this site, or beside small pages made in the test
- `tests/clicks-page.ts`: the page with the panel beside it, for the tests of recorded clicks. `tests/clicks-survey.ts` goes through all its elements
- `tests/presses.spec.ts`: what counts as a click when a list or a tab acts on the press, on small pages
- `tests/locators.spec.ts`: the rules for finding an element again, checked with the real Playwright on small pages
- `tests/browser.spec.ts`: records a chain on this site, and runs the browser test that the panel writes from it. `tests/browser-sites.spec.ts` and `tests/timing.spec.ts` do so on small sites
- `tests/browser-rows.spec.ts`, `tests/browser-names.spec.ts`: the same on small pages with rows, and with calls of one name
- `tests/browser-form-sign-in.spec.ts`: the same on a small site whose sign-in form reloads the page: the test checks the form's page loads, and fails at the step when one answers another status or does not come
- `tests/browser-project.ts`: the Playwright project that these run the test in
- `tests/panel-page.ts`: the Chromium and the small server that these use
- `tests/replay.spec.ts`, `tests/replay-keys.spec.ts`: runs the scripts generated from the recorded fixtures against this site
- `tests/playwright.spec.ts`: runs the Playwright tests generated from those fixtures with the real test runner. `tests/playwright-local.spec.ts` does so against a local server
- `tests/refusals.spec.ts`, `tests/refusals-accounts.spec.ts`: runs the refusal tests made from those fixtures against this site and against broken versions of it
- `tests/mocks.spec.ts`: runs the test that `docs/outputs.md` shows for mocks on the page of this site, while its API is dead
- `tests/cli-failure.spec.ts`: the file for an AI tool that `qadaddy run` writes, one run for each kind of failure
- `tests/rotation.spec.ts`: runs the scripts against this site with `AUTH_ROTATE_SESSION=on`, where the session cookie changes part-way
- `tests/site.ts`: builds and starts the site for the tests
- `tests/reading.ts`: checks what the tests read from the site and from a program they ran
- `tests/record-fixture.ts`: records a fixture (`npm run record`)

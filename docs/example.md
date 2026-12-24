# An example: a recording and its script

![The demo site on the left and the QADaddy panel on the right, while it records. Record clicks is ticked. The panel lists the opened pages, clicks and typed values with the 18 requests they made, starting with the sign-in, two of them left out of the script. Below are two detected links (the CSRF token header of each write), the choice between TypeScript, bash, Playwright test, Browser test and Refusal test, and the start of the generated TypeScript script](panel.png)

The picture is from before the variables got their prefix: where it shows `PASSWORD` and `EMAIL`, a script now has `QADADDY_PASSWORD` and `QADADDY_EMAIL`.

The panel above shows a recording made on the demo site: sign in, create a clock, create a room, open the home page. Another recording also adds the clock to the room. With the list refreshes removed, the bash script it gives is:

```bash
echo '1. POST /api/auth/sign-in/email' >&2
BODY=$(jq -c --arg v1 "$QADADDY_EMAIL" --arg v2 "$QADADDY_PASSWORD" 'setpath(["email"]; $v1) | setpath(["password"]; $v2)' <<<'{"email":null,"password":null}')
R1=$(call -X POST "${BASE_URL}/api/auth/sign-in/email" \
  -b "$JAR" -c "$JAR" \
  -H 'Content-Type: application/json' \
  -H "Origin: ${BASE_URL}" \
  --data-raw "$BODY")

echo '2. GET /api/csrf' >&2
R2=$(call -X GET "${BASE_URL}/api/csrf" \
  -b "$JAR" -c "$JAR")
R2_DATA_CSRFTOKEN=$(jq -er '.data.csrfToken' <<<"$R2")

echo '3. POST /api/assets' >&2
R3=$(call -X POST "${BASE_URL}/api/assets" \
  -b "$JAR" -c "$JAR" \
  -H 'Content-Type: application/json' \
  -H "Origin: ${BASE_URL}" \
  -H "X-CSRF-Token: ${R2_DATA_CSRFTOKEN}" \
  --data-raw '{"type":"clock","name":"Lobby clock","timezone":"America/Chicago"}')
R3_DATA_ID=$(jq -er '.data.id' <<<"$R3")

echo '4. POST /api/rooms' >&2
R4=$(call -X POST "${BASE_URL}/api/rooms" \
  -b "$JAR" -c "$JAR" \
  -H 'Content-Type: application/json' \
  -H "Origin: ${BASE_URL}" \
  -H "X-CSRF-Token: ${R2_DATA_CSRFTOKEN}" \
  --data-raw '{"name":"Boardroom"}')
R4_DATA_ID=$(jq -er '.data.id' <<<"$R4")

echo '5. POST /api/rooms/{rooms4.data.id}/assets' >&2
BODY=$(jq -c --arg v1 "$R3_DATA_ID" 'setpath(["assetId"]; $v1)' <<<'{"assetId":null}')
R5=$(call -X POST "${BASE_URL}/api/rooms/${R4_DATA_ID}/assets" \
  -b "$JAR" -c "$JAR" \
  -H 'Content-Type: application/json' \
  -H "Origin: ${BASE_URL}" \
  -H "X-CSRF-Token: ${R2_DATA_CSRFTOKEN}" \
  --data-raw "$BODY")
```

The room id in the last URL and the asset id in its body come from the two responses before it, and the CSRF token each write sends in a header comes from the `GET /api/csrf` response. The password is not in the steps: `QADADDY_PASSWORD` holds it, with the recorded password as its default, and a `QADADDY_PASSWORD` that you set wins. A file that an older version saved with its secrets taken out has no password to give, so its script stops and asks for `QADADDY_PASSWORD`. The session cookie the sign-in sets is kept in `$JAR` and sent on the later steps.

## The demo site

`demo/` is a small Next.js site to record against. You sign in with an email and a password, the session is an HttpOnly cookie, and every asset and room belongs to the user who made it. You can also create an API key there and call the API with the key in place of the cookie. You create assets (clocks, IP streams, videos), create rooms, and add assets to rooms. Every action is a JSON API call and the server makes every id, so later calls must reuse ids from earlier ones. The one exception is renaming a room, which is a Server Action: it is there to show a step that cannot be replayed.

The [steps in the README](../.github/README.md#use) set it up and run it. Settings, the API tables and the tests are in [demo/README.md](../demo/README.md).

If you start recording after signing in, the script cannot sign in. The panel shows a note, and the script asks for a live session cookie instead: copy the `Cookie` request header of an `/api/` request from the **Network** tab and pass it in `QADADDY_COOKIE`.

![The panel after a recording that started after the sign-in: a red note under the detected links says no sign-in call was recorded and the script will need QADADDY_COOKIE](panel-cookie-note.png)

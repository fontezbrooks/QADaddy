# What it handles

- `fetch` and XHR calls to the origins you choose, in the order they happened.
- Ids passed from one call to the next in a URL path, a query parameter, a JSON body or a form field. UUIDs, numbers with 6 or more digits, opaque tokens, URNs (`urn:example:post:7012...`) and global ids (`gid://shop/Product/1234567`) are matched.
- GraphQL over `POST`, where every call goes to one path and the ids are in `variables`. The panel names the operation of each step.
- A page whose calls go through its service worker. Chrome reports such a call twice; it is one step.
- Tokens passed from one call to the next in a request header: a CSRF token one call returns and the next sends in `X-CSRF-Token`, an access token sent as `Authorization: Bearer ...`, or an API key one call creates and later calls send in `X-Api-Key`. The script takes the value from the earlier response when it runs.
- Every request header that the page added: `Prefer`, `Accept-Profile`, `api-version`, `tenant-id`... Those that a browser adds by itself, such as `User-Agent`, are left out. A header that cannot be sent twice, such as `DPoP` or an old `If-Match`, is left out with a line that says so, and an `Idempotency-Key` or `X-Idempotency-Key` is new in each run. [All the rules](../extension/README.md#request-headers).
- Secret headers (`Authorization`, `Cookie`, `apikey`, `X-Api-Key`, `X-Session-Id` and others named like a token or key, or with a value that looks like one) whose value no recorded response returned. They are left out of the steps and become variables, such as `QADADDY_AUTHORIZATION`, with the recorded value as the default. One that you set wins.
- Secrets in a query string, a JSON body, a form-encoded body or the text fields of a multipart body, found by name (`password`, `token`, `api_key`, `secret`...). A recorded sign-in gives a script with `QADADDY_PASSWORD`, whose default is the recorded password, and one that you set wins. A file that an older version saved with its secrets taken out has no values to give: its script asks for each of these secrets and stops when one is not set.
- Sign-in. When the recording holds the call that signs in, the script signs in itself: it keeps the cookies the server sets and sends them on the later steps, sends the recorded password unless `QADADDY_PASSWORD` is set, and takes the address from `QADADDY_EMAIL` (optional; the recorded address is the default).
- The `Origin` header, which many sites check on a sign-in or a write. It follows the base URL of the page, which has a variable of its own when the API is on another address.
- More than one origin in one chain. A cookie set by one origin is never sent to another, and neither is a token. (The Playwright test follows Playwright's cookie rules, see [the limits](limits.md).)
- Names that must be unique. Tick a value that you typed, and each run sends it with an ending of its own, the same one at every place. [Unique test data](../extension/README.md#unique-test-data).
- Records that a run leaves behind. Mark a recorded `DELETE`, and it runs after the last step, also when a step failed. [Clean-up after a run](../extension/README.md#clean-up-after-a-run).
- Values no earlier response returned. The panel marks them in red, so you know the replay would reuse an old record.

What it does not handle: [limits.md](limits.md).

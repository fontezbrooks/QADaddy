# Publishing

`npm publish` makes the command line tool public: `dist/cli/`, `dist/extension/lib/`, `LICENSE`, `package.json` and the `README.md` in the root. It builds `dist/` first. The rest of this repo stays private. A version is permanent: its number can never be used again, and after 72 hours it is hard to take back.

npm shows the user name and the email address of the account that publishes. Use an account whose address may be public.

0.1.0 is on npm since 16 December 2026, so the next one needs a new number first: see **A later version** below. With a number that is taken, steps 3 and 4 end with `You cannot publish over the previously published versions`.

1. Start from a clean `main`:

   ```sh
   git switch main && git pull && npm ci && git status
   ```

2. Sign in. This opens the browser:

   ```sh
   npm login
   npm whoami
   ```

3. Try it. This runs the tests, lists the files and sends nothing. The list must have 45 files:

   ```sh
   npm publish --dry-run
   ```

4. Publish. The tests run again, and npm may ask for your second factor:

   ```sh
   npm publish
   ```

5. Check it in an empty folder. It must print `Usage: qadaddy generate ...`:

   ```sh
   cd "$(mktemp -d)" && npm init -y
   npm install -D qadaddy
   npx qadaddy --help
   ```

**A later version** has a new number, the same one in `package.json` and in `extension/manifest.json`. A test fails when they differ. Set the first with the command below and the second by hand, change the number in [the README](../.github/README.md#status), in [command-line.md](command-line.md) and in [extension/README.md](../extension/README.md), take out what the first two say about the older version on npm, merge that, and do the steps above again:

```sh
npm version 0.2.0 --no-git-tag-version
```

Projects get it with `npm install -D qadaddy@latest`. If a version is broken, publish a fixed one and mark the old one: `npm deprecate qadaddy@0.2.0 "Use 0.2.1"`.

When a file is added to the package, its test fails until the file is in the list in `cli/test/cli.test.ts`. Read the file first: it becomes public.

# Publishing

`npm publish` makes the command line tool public: `dist/cli/`, `dist/extension/lib/`, `LICENSE`, `package.json` and the `README.md` in the root. It builds `dist/` first. The rest of this repo is not in the package. A version is permanent: its number can never be used again, and after 72 hours it is hard to take back.

npm shows the user name and the email address of the account that publishes. Use an account whose address may be public.

Each number can be published once. `npm view qadaddy version` shows the newest one on npm. When the number in `package.json` is already there, it needs a new one first: see **A later version** below. With a number that is taken, steps 3 and 4 end with `You cannot publish over the previously published versions`.

1. Start from a clean `main`:

   ```sh
   git switch main && git pull && npm ci && git status
   ```

2. Sign in. This opens the browser:

   ```sh
   npm login
   npm whoami
   ```

3. Try it. This runs the tests, lists the files and sends nothing. The list must have 93 files:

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

**A later version** has a new number, the same one in `package.json`, in `extension/manifest.json` and in `extension/package.json`. A test fails when the first two differ. Set the first with the command below and the other two by hand, change the number in [command-line.md](command-line.md#without-npm) and in [extension/README.md](../extension/README.md), merge that, and do the steps above again:

```sh
npm version 0.3.0 --no-git-tag-version
```

Projects get it with `npm install -D qadaddy@latest`. If a version is broken, publish a fixed one and mark the old one: `npm deprecate qadaddy@0.2.0 "Use 0.2.1"`.

When a file is added to the package, its test fails until the file is in the list in `cli/test/package.test.ts`. Read the file first: it becomes public.

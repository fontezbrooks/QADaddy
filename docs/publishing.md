# Publishing

`npm publish` makes the command line tool public: `dist/cli/`, `dist/extension/lib/`, `LICENSE`, `package.json` and the `README.md` in the root. It builds `dist/` first. The rest of this repo is not in the package. A version is permanent: its number can never be used again, and after 72 hours it is hard to take back.

npm shows the user name and the email address of the account that publishes. Use an account whose address may be public.

Each number can be published once. `npm view qadaddy version` shows the newest one on npm. When the number in `package.json` is already there, it needs a new one first: see [A later version](#a-later-version). With a number that is taken, steps 3 and 4 end with `You cannot publish over the previously published versions`.

## Publish

1. Start from a clean `main`. `node -v` must say 22.18 or newer, and the last line must be `nothing to commit, working tree clean`:

   ```sh
   node -v
   git switch main && git pull && npm ci && git status
   ```

2. Sign in. The first command opens the browser, and the second one prints your user name:

   ```sh
   npm login
   npm whoami
   ```

3. Try it. This builds the tool, runs all tests, lists the files and sends nothing:

   ```sh
   npm publish --dry-run
   ```

   The last line must be `+ qadaddy@` with the new number, and the line above it ends with `(dry-run)`. Read the list of files. It may hold only `LICENSE`, `README.md`, `package.json`, and `.js` and `.d.ts` files in `dist/cli/` and `dist/extension/lib/`. One of the tests compares it, name by name, with the list in `cli/test/package.test.ts`.

4. Publish. The tests run again, and npm may ask for your second factor:

   ```sh
   npm publish
   ```

   The last line is `+ qadaddy@` with the number again. If it ends with an error, look at `npm view qadaddy version` before you try again: the version can be there all the same.

5. Check it in an empty folder. `npm ls` must show the new number, which can take a few minutes, and the last command must print `Usage: qadaddy generate ...`:

   ```sh
   cd "$(mktemp -d)" && npm init -y
   npm install -D qadaddy@latest
   npm ls qadaddy
   npx qadaddy --help
   ```

Projects get the new version with `npm install -D qadaddy@latest`. If a version is broken, publish a fixed one and mark the old one, for example `npm deprecate qadaddy@0.3.0 "Use 0.3.1"`.

## A later version

Do this on a branch, merge it, and then follow the steps above.

1. Find every place that names the version of today:

   ```sh
   git grep -nF "$(node -p 'require("./package.json").version')" -- ':!*package-lock.json'
   ```

2. Set the new number in `package.json` and `package-lock.json`. `minor` is for something new, so 0.3.0 becomes 0.4.0. `patch` is for repairs only, so it becomes 0.3.1. This makes no git tag:

   ```sh
   npm version minor --no-git-tag-version
   ```

3. Set the same number by hand in these places. A test fails when the first one differs from `package.json`:

   - `extension/manifest.json`, the number that Chrome shows
   - `extension/package.json`
   - [extension/README.md](../extension/README.md), the line that begins with "Version"
   - [command-line.md](command-line.md#without-npm), the name of the `.tgz` file

4. Leave the other places that the first step found. A sentence such as "needs 0.3.0 or newer" stays true, and so does one about a file that an older version saved. A number in a test is a sample. `demo/` has a number of its own.
5. Say which version a new option or format needs, where the others are named: in `README.md` in the root (the page on npm), in [.github/README.md](../.github/README.md#status) and in [command-line.md](command-line.md). Write "0.4.0 or newer", and not what npm has today: then it is true before and after the publish.
6. Write the [list of changes](../CHANGELOG.md): a new part on top, with what a person must do after the update first, and then what is new, with the command or the button. Go through the pull requests since the last version, and try each line.

When a file is added to the package, its test fails until the file is in the list in `cli/test/package.test.ts`. Read the file first: it becomes public.

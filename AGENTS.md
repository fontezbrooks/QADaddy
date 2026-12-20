## Code Review Rules

These rules are for reviewing a pull request. They do not change how code is written here.

Reworked from the review agents of [ECC](https://github.com/affaan-m/ECC), MIT License, Copyright (c) 2026 Affaan Mustafa. The licence text is in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

### Before you report a finding

- Report it only when you are sure it is a real problem. Name the file and line, the input or state that triggers it, and the bad result.
- Read the code around the change first: callers, types, tests, and what the framework already does. Drop the finding when one of them handles the case.
- For P0 and P1, also say why the existing types, checks and tests do not stop it. If you cannot, lower the priority or drop the finding.
- Report one cause once, with all the places it affects.
- Leave unchanged code alone, unless the change makes it fail or it holds a P0 security problem.
- No finding is a valid result. Do not add small remarks to have something to say.

### What counts as serious

- **P0**: anyone can use it to get in, read private data or run code; or it loses or corrupts data in normal use.
- **P1**: a wrong result, crash, broken promise to existing users, or security hole that a realistic case reaches.
- **P2**: a real fault with a small effect or a rare trigger. Name the trigger.
- Do not report anything below P2.

### What to check

- **Behavior**: something that worked before and now does not, also for saved data, command line options, exit codes and public functions. Check empty, missing, repeated and very large input.
- **Errors**: a failure that is hidden, reported as success, or leaves work half done. A call to another service without a time limit.
- **Order and timing**: two runs at once, a retry that does the work twice, an old answer that overwrites a newer one.
- **Data**: a query or list that grows without limit, one query per row, a migration that loses data or breaks the running version.
- **Interface**: a state that shows old data, or a load or save that fails without telling the user.
- **Tests**: new behavior or a fixed bug without a test that would fail without the change. A test that passes whatever the code does.
- **Automatic fixes**: a change by the linter or formatter that also changes what the code does.
- **Cost**: a new call to a paid service or a larger AI model that the task does not need.
- **These rules**: a change that makes a sentence in `AGENTS.md` or `SECURITY.md` untrue, and leaves that sentence as it is.

### Security in every review

Also follow `SECURITY.md` when the repository has one. Always check for:

- Secrets in code, logs, error messages or files made for sharing. Give the place and the kind of secret, never its value.
- Outside input that reaches a query, a shell command, a file path, HTML, or the address of a request.
- A route or action without a check of who is asking and whether this record is theirs.
- A state change that another website can trigger through the user's cookies.

### Known false alarms

Do not report these without proof from this repository:

- Formatting, naming, length, complexity, import order, and anything else the linter or formatter decides.
- "Add error handling" or "validate input" when a caller or the framework already does it.
- A possible null value that a type or an earlier check rules out.
- A missing `await` on a call that is detached on purpose.
- One query per item over a short, fixed list.
- Fixed values, fake passwords and sample keys in tests, examples and `.env.example`.
- `Math.random()`, MD5 or SHA-1 where nothing depends on them for security.
- A different language, library or structure than the one the project uses.
- A gap that `docs/limits.md` or `extension/README.md` already names, unless the change makes it larger.

### This project

QADaddy turns recorded API calls and clicks into scripts and tests that people run on their own computer and in GitHub Actions.

- **Recorded text must not become code.** The recorded site chooses the addresses, methods, field names, GraphQL operation names and page texts, and whoever hands over a recording chooses its file name. Flag one that goes unescaped into a generated script, a comment, a test title or the workflow of `qadaddy ci`: it would run on the user's computer. Safe way: `JSON.stringify`, or `templateText` and `escapeTemplate` in a template literal; `shellQuote` in bash; `inComment` in a comment; `pathWord` in the workflow; `written` of `extension/lib/postman-text.ts` for double braces in a collection, which Postman and Bruno read as a variable. The file for an AI tool (`cli/failure.ts`) gets no recorded or live value, only kinds and names of ordinary words, through `cli/shapes.ts`. A test sends quotes, a backtick, `${` and line ends, also U+2028, through each output that the change touches.
- **A replay keeps users, sites and records apart, in every output.** Flag a generated script that sends an id, name, cookie or token of one user, site or record in place of another's, or an old one after the server gave a new one. The run then fails without a reason, or passes without a proof. Check each output that has the same step: TypeScript, bash, Playwright, refusal test, k6 and the collection. Safe way: take the value from the step that made it, and give each address its own cookies (`step.jar`). What `docs/limits.md` names, such as Playwright's own cookie store, is known.
- **What the commands print and how they end is a promise.** Workflows of users depend on it. `qadaddy run` ends with 0 only when all tests pass, 1 when one fails, and 2 when the command itself is wrong. `generate` prints only the script, the file of mocks, the OpenAPI draft or the collection on stdout, and notes go to stderr. Flag a changed exit code, option or variable name without its docs and tests, a recording that was broken off and counts as passed, and a check that comes after the first file is written or the first test is started.
- **A script that QADaddy writes reads only variables that begin with `QADADDY_`, and `BASE_URL` with its numbered ones.** Flag any other name in a script, a test or the workflow of `qadaddy ci`, also one that is fixed in the code. A collection for Postman and Bruno also reads the variables that its own scripts set. The computer or workflow holds others, such as `GITHUB_TOKEN`, and the script could send them. Safe way: `PREFIX` in `extension/lib/plan-fields.ts` stands in front of each name. Two things are meant to be so: the workflow sets `PLAYWRIGHT_JUNIT_OUTPUT_FILE` for Playwright, and the command itself, which is no script, looks at `CI` and at settings of Node.

# Ultracite Code Standards

This project uses **Ultracite**, a zero-config preset that enforces strict code quality standards through automated formatting and linting.

## Quick Reference

- **Format code**: `npx ultracite fix`
- **Check for issues**: `npx ultracite check`
- **Diagnose setup**: `npx ultracite doctor`

Oxlint + Oxfmt (the underlying engine) provides robust linting and formatting. Most issues are automatically fixable.

---

## Core Principles

Write code that is **accessible, performant, type-safe, and maintainable**. Focus on clarity and explicit intent over brevity.

### Type Safety & Explicitness

- Use explicit types for function parameters and return values when they enhance clarity
- Prefer `unknown` over `any` when the type is genuinely unknown
- Use const assertions (`as const`) for immutable values and literal types
- Leverage TypeScript's type narrowing instead of type assertions
- Use meaningful variable names instead of magic numbers - extract constants with descriptive names

### Modern JavaScript/TypeScript

- Write functions as arrow functions assigned to `const`, and define them above where they're used
- Prefer `for...of` loops over `.forEach()` and indexed `for` loops
- Use optional chaining (`?.`) and nullish coalescing (`??`) for safer property access
- Prefer template literals over string concatenation
- Use destructuring for object and array assignments
- Use `const` by default, `let` only when reassignment is needed, never `var`

### Async & Promises

- Always `await` promises in async functions - don't forget to use the return value
- Use `async/await` syntax instead of promise chains for better readability
- Handle errors appropriately in async code with try-catch blocks
- Don't use async functions as Promise executors

### React & JSX

- Use function components over class components
- Call hooks at the top level only, never conditionally
- When a hook dependency rule fires, first check whether the effect is needed, and whether adding the dependency changes when it runs
- Use the `key` prop for elements in iterables (prefer unique IDs over array indices)
- Nest children between opening and closing tags instead of passing as props
- Don't define components inside other components
- In JSX, work out a multi-way condition in a variable or helper above the `return`, not in a chain of ternaries

### Accessibility

- Use semantic HTML first; add ARIA only when no native element fits
- Provide meaningful alt text for images
- Use proper heading hierarchy
- Add labels for form inputs
- Make anything clickable a `<button>` or a link, so it works from the keyboard; don't add key handlers to a `<div>`
- Use semantic elements (`<button>`, `<nav>`, etc.) instead of divs with roles

### Error Handling & Debugging

- Remove `console.log`, `debugger`, and `alert` statements from production code
- Throw `Error` objects with descriptive messages, not strings or other values
- Use `try-catch` blocks meaningfully - don't catch errors just to rethrow them
- Prefer early returns over nested conditionals for error cases

### Code Organization

- Keep functions focused and under reasonable cognitive complexity limits
- Extract complex conditions into well-named boolean variables
- Use early returns to reduce nesting, and put braces around every `if` body, including a one-line guard
- Use a single ternary for a choice between two values. For three or more outcomes, use early returns or a lookup; never nest ternaries
- Group related code together and separate concerns
- Avoid import cycles; move shared code into a module both sides import
- Don't leave TODO or FIXME comments in new code. For an existing one, do the task, delete it if it's done, or leave it; never reword it to get past the linter

### Security

- Add `rel="noopener noreferrer"` when using `target="_blank"` on links
- Avoid `dangerouslySetInnerHTML` unless absolutely necessary
- Don't use `eval()` or assign directly to `document.cookie`
- Validate and sanitize user input

### Performance

- Avoid spread syntax in accumulators within loops
- Use top-level regex literals instead of creating them in loops, unless the regex has the `g` or `y` flag (a shared one keeps its position between calls)
- Avoid barrel files (index files that only re-export other modules) inside an app; a package's entry point is fine
- Use proper image components (e.g., Next.js `<Image>`) over `<img>` tags

### Framework-Specific Guidance

**Next.js:**

- Use Next.js `<Image>` component for images
- Use `next/head` or App Router metadata API for head elements
- Use Server Components for async data fetching instead of async Client Components

**React 19+:**

- Use ref as a prop instead of `React.forwardRef`

**Solid/Svelte/Vue/Qwik:**

- Use `class` and `for` attributes (not `className` or `htmlFor`)

---

## Testing

- Write assertions inside `it()` or `test()` blocks
- Avoid done callbacks in async tests - use async/await instead
- Don't use `.only` or `.skip` in committed code
- Keep test suites reasonably flat - avoid excessive `describe` nesting

## When Oxlint + Oxfmt Can't Help

Oxlint + Oxfmt will catch most mechanical issues automatically. Focus your attention on:

1. **Business logic correctness** - Oxlint + Oxfmt can't validate your algorithms
2. **Meaningful naming** - Use descriptive names for functions, variables, and types
3. **Architecture decisions** - Component structure, data flow, and API design
4. **Edge cases** - Handle boundary conditions and error states
5. **User experience** - Accessibility, performance, and usability considerations
6. **Documentation** - Add comments for complex logic, but prefer self-documenting code

---

Most formatting and common issues are automatically fixed by Oxlint + Oxfmt. Run `npx ultracite fix` before committing to ensure compliance.

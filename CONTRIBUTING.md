# Contributing to Relay

Thank you for your interest in contributing. Relay is maintained on a
best-effort basis alongside commercial work, so please read this first
to set the right expectations.

---

## How this project is maintained

- **Bug fixes and clear improvements** — PRs are welcome and will be reviewed,
  though not on a fixed schedule.
- **New features** — discuss in a GitHub Discussion before writing code.
  Features that add significant scope or maintenance burden are unlikely to be
  merged even if well-written.
- **Issues** — the issue tracker is disabled. Use
  [GitHub Discussions](https://github.com/illimitable-consulting-private-limited/relay-chat-service/discussions) for bug reports, questions, and
  feature ideas.

If you need something specific and cannot wait, the MIT license means you are
free to fork and maintain your own version.

---

## Reporting a bug

Open a Discussion in the **Bug Reports** category. Include:

- Relay version / commit hash
- Node.js version and OS
- Minimal reproduction steps
- What you expected vs. what happened
- Relevant log output or error messages

---

## Submitting a pull request

1. **Open a Discussion first** for anything beyond a straightforward bug fix.
   This avoids wasted effort if the direction is not aligned.

2. **Fork the repository** and create a branch from `main`.

3. **Keep the scope small.** A PR that does one thing is far more likely to be
   reviewed and merged than one that does five things at once.

4. **Add or update tests.** Relay has 202 integration tests. PRs that touch
   server behaviour without corresponding test coverage will not be merged.
   See [Running tests](#running-tests) below.

5. **Do not break existing tests.** Run the full suite before opening the PR.

6. **Update documentation** if your change affects the API, socket events, or
   SDK behaviour. The relevant files are in `docs/`.

7. **One commit per logical change** with a clear message describing *why*,
   not just *what*.

---

## Development setup

**Prerequisites**

- Node.js 18+
- A running MongoDB instance (local or remote)
- Optional: Redis or Valkey for multi-process mode

**Install and run**

```bash
git clone <your-fork>
cd relay-chat-service
npm install
cp .env.example .env
# Edit .env — at minimum set MONGODB_URI, RELAY_ADMIN_KEY, OPERATOR_JWT_SECRET
npm start
# → http://localhost:3001
```

**Development mode** (auto-restart on file changes):

```bash
npm run dev
```

**Create the first operator account** (required for the admin dashboard):

```bash
node scripts/create-operator.js admin@example.com "Your Name" "yourpassword123!"
```

---

## Running tests

Tests require a local MongoDB instance. They run against a dedicated
`relay_test` database and clean up after themselves.

```bash
npm test
```

The suite runs in band (`--runInBand`) because tests share a single server
process. All 202 tests must pass before a PR will be considered.

If you are adding a new feature, add tests in the relevant `tests/` file.
If you are fixing a bug, add a test that fails before your fix and passes
after.

---

## Code conventions

- **JavaScript (CommonJS, Node.js 18+)** — no TypeScript, no build step for
  the server.
- **Single quotes**, **2-space indentation**, **semicolons**.
- Keep route handlers thin — business logic belongs in models or helpers,
  not inline in the route.
- Do not add comments that describe *what* the code does. Comments are for
  *why* — hidden constraints, workarounds, non-obvious invariants.
- Security-sensitive areas (auth middleware, rate limiting, block enforcement)
  require extra care. If your PR touches these, expect closer review.

---

## License

By submitting a pull request you agree that your contribution will be licensed
under the [MIT License](LICENSE) that covers this project.

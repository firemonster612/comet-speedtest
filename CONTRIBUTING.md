# Contributing

Thanks for taking the time to work on Comet.

Comet has two jobs: a browser speed-test library for teams building their
own client, and a production app for teams that want a deployable branded page.
Changes should keep those two jobs separate. The public library Interface should
stay small; diagnostics and test-only helpers belong on explicit subpaths.

## Setup

Use Node 22 (the version CI runs) and pnpm 11.8.0, which `packageManager` in
`package.json` pins. Do not use npm for this repo.

```sh
pnpm install
pnpm exec playwright install --with-deps chromium firefox
```

The second command installs the browsers `pnpm check` runs the browser tests in.
Without it, the browser tests fail with a missing-executable error.

`pnpm check` runs the quick formal checks: TLA-ts, which needs no Java, and the
Lean proofs, which need [elan](https://github.com/leanprover/elan):

```sh
curl -sSf https://raw.githubusercontent.com/leanprover/elan/master/elan-init.sh | sh -s -- -y --default-toolchain none
```

elan fetches the pinned Lean toolchain on first use (about 3 GB). The full
`pnpm formal` (TLC and Apalache, also run in CI) needs Java 17 or newer on
`PATH`; it downloads the pinned checkers on first use.

## Local Development

```sh
pnpm dev             # playground (prod app but with dev tools sidebar for debugging)
pnpm dev:prod        # production app
pnpm build          # bundle all the packages into their respective `dist` folders
pnpm test:packages  # pack the publishable packages and build a project from each create-app mode
pnpm check          # format check, lint, dead code (knip), guardrails, typecheck, unit tests, quick formal checks, build, browser tests, pnpm test:packages
pnpm formal         # every formal check: TLA-ts, TLC, Apalache, Lean, code patches (needs Java)
```

Vite and Vitest read workspace source through `workspace-vite-aliases.ts`.

The published packages live in `packages/`: `core` (engine and runtime config),
`widget` (React UI), `mock` (loopback endpoints for `dev:mock`), `production`
(the `comet-speedtest` CLI and bundled app) and `create-app`. Inside core,
`src/config` is the lowest layer: the guardrails stop it importing the rest of
core.

## Pull Requests

Before opening a pull request:

- Keep the change focused.
- Add or update tests when behavior changes.
- Update docs when public behavior, config, or deployment steps change.
- Add an entry under `## Unreleased` in `CHANGELOG.md` for any user-visible change.
- Run `pnpm check`.

For public Interface changes, explain the compatibility impact. If a change
makes callers learn more about internals, it probably belongs behind a narrower
Module or subpath.

### Guardrails

`pnpm check` runs `pnpm guardrails` (`scripts/check-guardrails.mjs`), which
enforces file-size limits, layer import boundaries, and bans on bare lint/type
suppressions, raw timers, and raw React effects:

- Existing exceptions live in `scripts/guardrail-baselines.json` and only
  ratchet down. If your change lowers a file's count below its baseline, update
  or remove that entry in `scripts/guardrail-baselines.json`.
- Files listed in a `formal/<check>/check.json` `covers` are modelled by that
  formal check (see `docs/formal-verification.md`). When you edit a covered
  file, review the spec against the change, run `pnpm formal`, then
  `node scripts/update-formal-sync.mjs <check>`.

The widget build has its own scope check: `packages/widget/scripts/finish-css.mjs`
fails the build if a rule in its `styles.css` escapes
`@scope (.comet) to (.ls-slot > *)`, so the widget's CSS never reaches the host
page or host content in its slot.

## Architecture Notes

The current architectural decisions live in `docs/adr/`. Read the ADRs before
changing core package exports, runtime config behavior, worker adapters, or local
source-vs-dist wiring.

The project vocabulary in `CONTEXT.md` is meant to stay current. If you add a
new domain term, add it there too.

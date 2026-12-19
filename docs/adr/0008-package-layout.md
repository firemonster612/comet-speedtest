# ADR 0008: Package Layout

## Status

Accepted. Amends [ADR 0001](0001-public-core-interface.md),
[ADR 0002](0002-runtime-config-compatibility.md),
[ADR 0006](0006-create-app-distribution.md) and
[ADR 0007](0007-published-widget.md).

## Context

Two package boundaries made Comet harder to use than it needed to be:

- `@comet-speedtest/config` and `@comet-speedtest/core` were two packages for one
  concept. Almost every consumer installed both, the widget needed both as
  peers, and core already re-exported config's types and `RuntimeConfigError`.
  The split existed only so the Node CLI could validate a config without the
  engine, but core's root already imports cleanly in plain Node.
- The mock endpoints lived in `@comet-speedtest/production`. Source and core
  projects, and widget hosts, installed the whole prebuilt app (about 2.4 MB
  unpacked) as a devDependency to get a 200-line dev server plugin, and
  "production" was a strange dependency for a development tool.

## Decision

Fold the runtime config into core and extract the mock, in 0.4.0, which is
already a breaking release.

- `packages/config` moves to `packages/core/src/config`. Everything
  `@comet-speedtest/config` exported is a root export of
  `@comet-speedtest/core` under the same name. `/schema.json` and `/fields` move
  to `@comet-speedtest/core/schema.json` and `@comet-speedtest/core/fields`.
  There is no compatibility package or re-export shim.
- Inside core, `src/config` stays the lowest layer: the guardrails stop it
  importing the rest of core, as they stopped the old package importing core.
- `@comet-speedtest/mock` publishes the mock endpoints with no runtime
  dependencies: the `cometMockEndpoints()` Vite plugin, plus `handleMockRequest`
  and `readMockContext` for `comet-speedtest dev --mock`.
- The widget's peers are `react`, `react-dom` and `@comet-speedtest/core`.
- `--source` and `--core` projects depend on `@comet-speedtest/core` (and the
  widget for `--source`) with `@comet-speedtest/mock` as a devDependency. Their
  `check` validates the config with a project-owned `scripts/check-config.mjs`
  that calls `validateConfig`, so they no longer install
  `@comet-speedtest/production`. Only `--deploy` projects do.

## Consequences

Library consumers install one package and change only import specifiers. The
`$schema` URL in generated configs points at `@comet-speedtest/core`. The old
`@comet-speedtest/config` package gets an npm deprecation notice after the
release.

Core's root interface grows by the config helpers. They were already part of
every consumer's install, and the config types were already re-exported.

The production package is only the deployable app and its CLI. A change to the
mock endpoints ships in `@comet-speedtest/mock`, which the CLI depends on.

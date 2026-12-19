# Release Scope

Comet currently has two release tracks:

- Published library Modules: `@comet-speedtest/core` and
  `@comet-speedtest/widget`.
- Published development Module: `@comet-speedtest/mock`.
- Published distribution Modules: `@comet-speedtest/production` and
  `@comet-speedtest/create-app`.
- Repository-owned app implementation: the Production app in `apps/production`.

## Published Libraries

`@comet-speedtest/core` is the publishable speed-test Module. Its root Interface
covers a Speed test run, the Runtime config (defaults, validation,
normalization, loading and export), result records, plans, quality scoring, and
grading. The config's JSON Schema (`/schema.json`) and editor field specs
(`/fields`) have their own subpaths. Diagnostics and test-only seams stay on
explicit subpaths so specialized Adapters do not become part of the default
production Interface by accident (ADR 0008).

`@comet-speedtest/widget` is the publishable first-party UI Module (ADR 0007).
Its Interface is `SpeedTestWidget`, `ThemeToggle`, their prop types, the scoped
`styles.css`, the CSS tokens on the widget root, and the `data-comet` test hooks.
Its shadcn primitives, hooks and helpers are internal.

These are the library packages intended for custom speed test clients.

## Published Development Module

`@comet-speedtest/mock` serves Mock endpoints for local development. Its
Interface is the `cometMockEndpoints()` Vite plugin and the Node
`handleMockRequest` / `readMockContext` pair that `comet-speedtest dev --mock`
uses. Source and core projects install it as a devDependency (ADR 0008).

## Published Distribution Modules

`@comet-speedtest/production` is the deployable Production app Module. Its
Interface is the `comet-speedtest` command set plus the `public/` runtime files a
generated deployment owns. Only Deployable configured apps depend on it. It does not export React components, UI primitives, or
hooks.

`@comet-speedtest/create-app` is the Create command Module. It creates three
project shapes: a Deployable configured app, a Source app, or a minimal
core-library example. It assembles generated project files from canonical repo
source during package build instead of maintaining a duplicate template source
tree.

## Private Workspace Modules

The workspace root remains private and exists for repository coordination,
scripts, and dependency catalogs.

`apps/production` remains private. The Production app is canonical first-party
source that builds the bundled static app shipped by
`@comet-speedtest/production`, and the app shell Source app generation copies.
It uses only the widget's public Interface.

`apps/playground` remains private. The Playground is the engineering workbench for
tuning Runtime config, endpoints, theme, sampling, latency, and throughput live.
It is the one workspace consumer allowed to import the widget's internals.

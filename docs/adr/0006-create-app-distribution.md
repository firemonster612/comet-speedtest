# ADR 0006: Create App Distribution

## Status

Superseded in part by [ADR 0007](0007-published-widget.md): first-party UI is now
the published `@comet-speedtest/widget`, and source apps depend on it instead of
copying it. The deployable and core-library parts stand, except that per
[ADR 0008](0008-package-layout.md) `@comet-speedtest/config` is part of
`@comet-speedtest/core`, and source and core projects get their mock endpoints
from `@comet-speedtest/mock` instead of `@comet-speedtest/production`.

## Context

The Production app is intended to be deployable, but users should not have to
clone the monorepo and copy files by hand. Publishing the first-party UI as a
normal npm package would expose a React/Tailwind/shadcn-oriented Interface that
is easy to misuse as an embeddable widget contract.

## Decision

Keep first-party UI in private `@comet-speedtest/internal-ui`.

Publish `@comet-speedtest/production` as the deployable app Module. Its Interface
is the `comet-speedtest` command set and project-owned `public/` files, not React
components.

Publish `@comet-speedtest/create-app` as the Create command Module. It creates:

- a Deployable configured app that depends on `@comet-speedtest/production`.
- a Source app that copies the Production app and internal UI implementation into
  a standalone Vite app.
- a minimal core-library example for callers building their own UI.

Generated source app artifacts are assembled during package build from
`apps/production` and `internal/ui`. The repo does not maintain a second template
source tree.

## Consequences

Deployers get a small config-and-assets project. Source customizers get editable
UI source that they own after creation. Library builders continue to depend on
`@comet-speedtest/core` and `@comet-speedtest/config`.

The private UI Module keeps locality for first-party apps without becoming a
public npm Interface. Source app users do not receive automatic UI updates;
updating copied UI source is their responsibility.

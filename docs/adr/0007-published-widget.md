# ADR 0007: Published Widget

## Status

Accepted. Supersedes the "keep first-party UI private" decision of
[ADR 0006](0006-create-app-distribution.md). Amended by
[ADR 0008](0008-package-layout.md): with config folded into core, the widget's
peers are `react`, `react-dom` and `@comet-speedtest/core`.

## Context

ADR 0006 kept the first-party UI in a private `@comet-speedtest/internal-ui`
module and gave source customizers a copy of it. The first real consumer to
reuse the UI, speedtest-server, uses `SpeedTestWidget` unmodified as its default
look with its own panel below it. Getting there through `create-app --source`
cost them:

- About 3,100 lines of vendored UI, plus Tailwind v4, the `@/` alias and every
  UI dependency.
- Scoping their own CSS under `:where(.app)`, because the UI's global CSS
  (full Tailwind preflight, rules on `:root`, `.dark`, `*`, `body`, `button`,
  `summary`, and a global reduced-motion `!important` rule) collided with theirs.
- Rewiring the theme toggle, because the theme wrote tokens and `.dark` onto
  `<html>`.
- Tests that read raw DOM, because the widget had no stable hooks.
- Updates by regenerating a source app and copying the folder by hand.

A three-model review council scored UI reuse 4/10 and unanimously recommended a
published widget package.

## Decision

Publish the UI as `@comet-speedtest/widget` at the same version as the other
packages. `internal/ui` moves to `packages/widget`; there is one copy of each
component.

- The public interface is `SpeedTestWidget`, `ThemeToggle` and their prop types.
  The shadcn primitives, hooks and helpers stay internal.
- The package ships prebuilt CSS. Every rule is inside
  `@scope (.comet) to (.ls-slot > *)`, so it reaches neither the host page nor
  host content passed as `children`; only `@font-face`, `@keyframes` and
  `@property` are global. The build fails if a rule escapes the scope.
- The theme lives on the widget root: tokens and the color-scheme attributes are
  written there, `colorScheme` is a controlled prop, and Base UI portals render
  inside the root. `CometThemeProvider` is removed.
- `children` render below the results, inside the root (the slot).
- `data-comet` attributes are stable test hooks.
- `react`, `react-dom`, `@comet-speedtest/core` and `@comet-speedtest/config`
  are peer dependencies, so a host shares one engine and config package with
  the widget. UI libraries are normal dependencies.
- The production app and the playground consume the package. `create-app
--source` generates the app shell (the production app source) and depends on
  the widget instead of copying it.

## Consequences

Hosts install one package, import one stylesheet, and upgrade by version bump.
The widget's props, CSS tokens, scoping and test hooks are now a public contract
that follows semver.

Source apps no longer own the widget's internals. Teams that need to change the
widget itself fork it; everything around it (layout, loading and error states,
result handling) stays in the generated app shell.

The workspace playground still reuses internal primitives (`Button`, `Alert`,
`cn`) from the widget's source through a workspace-only alias. The guardrails
allow that import only from `apps/playground`.

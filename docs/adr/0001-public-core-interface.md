# ADR 0001: Public Core Interface

## Status

Accepted. Amended by [ADR 0008](0008-package-layout.md): the root interface also
exports the runtime config helpers and types, and the config's JSON Schema and
editor field specs are the `/schema.json` and `/fields` subpaths.

## Context

The root `@comet-speedtest/core` interface exported the concrete engine class, synthetic adapters, transport resolution, latency helpers, and sampling helpers. That made internal seams look as stable as the speed test result interface.

## Decision

The root `@comet-speedtest/core` interface exposes `createSpeedTest`, target selection (`selectTarget`), speed-test/result types, result records, plans, quality scoring, and bufferbloat grading. Diagnostics helpers move to `@comet-speedtest/core/diagnostics`. Test adapters move to `@comet-speedtest/core/testing`.

## Consequences

Production code depends on the smaller speed-test/result interface. Tests and diagnostic tools can still use lower-level modules, but their imports make that dependency explicit. Future breaking-change review treats `.` as the stable interface and subpaths as narrower contracts.

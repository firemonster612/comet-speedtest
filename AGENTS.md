# What Comet is

The Comet project is both a core library and an optional production-ready application.

The core library is a building block for your speed test client. It handles measurement algorithms, browser compatibility, worker transport management, and edge cases so consumers only build UI or app-specific logic.

The production app is for teams that want a deployable, branded speed test page without building their own UI. It stays simple to deploy and brand, and follows best practices for using the library since it also serves as the reference consumer.

# Instructions

- Never consider any task complete until `pnpm check` passes with zero errors and zero warnings.
- `pnpm check` runs formatting, strict linting (`oxlint --deny-warnings`), dead-code detection (`knip`), repo guardrails (`scripts/check-guardrails.mjs`, including file-size limits, layer imports, timer/effect/suppression bans, and formal-check sync), typechecking, unit tests, the quick formal checks (`pnpm formal:quick`, TLA-ts and Lean), builds, browser tests, and package smoke tests.
- Prefer larger architectural changes that improve maintainability, scalability, and code quality over messy workarounds.
- When changing a file listed in a `formal/<check>/check.json` `covers`, review that check's spec against the change (`docs/formal-verification.md`), run `pnpm formal` (needs Java), and re-sync with `node scripts/update-formal-sync.mjs <check>`.
- To measure accuracy, use the test farm in the private `speedtest-server` repo, under `tools/speed-accuracy`. Its README sets up a blank machine, and its `page.sh` takes a path to this checkout, so unpublished changes can be tested. This repo is public: never copy that code or its host details here. Update `docs/library/accuracy.md` when a release changes the results.
- Keep the runtime verification guide (located via `agent-ready/guide-path.sh`) up to date whenever user-facing flows change.

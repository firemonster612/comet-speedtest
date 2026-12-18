# Releasing

Every non-private package under `packages/` is published to npm at one shared
version. `scripts/release.mjs` lists them, and `pnpm check` (the guardrails)
fails when their versions differ or when `CHANGELOG.md`'s newest release heading
doesn't match.

## Release steps

1. On a branch, set the version and write the changelog section:

   ```sh
   node scripts/release.mjs set-version 0.4.0
   ```

   Add `## 0.4.0 - YYYY-MM-DD` to the top of `CHANGELOG.md`. Its body becomes
   the GitHub release notes.

2. Run `pnpm check`, open a PR, and merge it once CI passes.

3. Tag the merge commit on `main` and push the tag:

   ```sh
   git checkout main && git pull
   git tag -a v0.4.0 -m "Release 0.4.0"
   git push origin v0.4.0
   ```

The tag starts `.github/workflows/release.yml`, which:

1. Runs the full `pnpm check` (the same workflow as PRs).
2. Fails unless the tag equals `v<version>` of every published package and the
   newest changelog release (`release.mjs verify-tag`).
3. Publishes every package with `pnpm -r publish`, which goes in dependency
   order and skips versions npm already has, so a rerun after a partial failure
   is safe.
4. Waits until every tarball downloads (`release.mjs wait-for-npm`). npm serves
   the new metadata minutes before the tarballs, so installing straight away can 404.
5. Creates the GitHub release from the changelog section.

### One-time setup

The workflow publishes with the `NPM_TOKEN` repository secret: an npm automation
or granular token with publish rights on the `@comet-speedtest` scope.

```sh
gh secret set NPM_TOKEN
```

## What `pnpm check` proves about the packages

`pnpm check` ends with `pnpm test:packages` (`scripts/test-packages.mjs`), which
checks what users install rather than the workspace source:

1. Packs every published package from a clean `dist`. Each `prepack` builds what
   it ships, and config, core and widget fail the pack if any `main`, `types` or
   `exports` target is missing (`scripts/check-package-entries.mjs`). The widget
   build also fails if its `styles.css` has a rule outside `@scope (.comet)`.
2. Installs the config, core and widget tarballs into a consumer project,
   type-checks `docs/npm-smoke/consumer.ts` and `widget-consumer.tsx` with
   `NodeNext` resolution and `skipLibCheck` off, imports every JS `exports` entry
   in Node, checks the widget stylesheet and its font ship, and checks the
   declaration maps.
3. Runs the packed `create-comet-speedtest-app` in every mode, installs each
   generated project, and runs its `check` (and `build` for the deployable one).

Every scratch project overrides the `@comet-speedtest/*` packages with the local
tarballs, so nothing from the scope comes from the registry.

## After a release

Smoke-test from npm with the **exact** version. pnpm 11's `minimumReleaseAge`
setting can make an unpinned install resolve to the previous release for a while
after publishing:

```sh
pnpm create @comet-speedtest/app@0.4.0 comet-smoke --deploy --yes --no-git
cd comet-smoke && pnpm dev:mock
```

## Publishing by hand

Only if CI is unavailable. pnpm 11 ignores tokens in a project `.npmrc` and
`NPM_CONFIG_USERCONFIG`; it reads auth from its own config
(`~/.config/pnpm/auth.ini`), which `pnpm config set` writes:

```sh
pnpm config set "//registry.npmjs.org/:_authToken" <token>
pnpm whoami
pnpm check
pnpm -r --filter "./packages/*" publish --access public
node scripts/release.mjs wait-for-npm
```

Then tag and create the GitHub release as above.

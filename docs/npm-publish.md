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

   Rename `## Unreleased` in `CHANGELOG.md` to `## 0.4.0 - YYYY-MM-DD`. Its
   body becomes the GitHub release notes, and the guardrails fail while it is
   empty.

2. Run `pnpm check`, open a PR, and merge it once CI passes.

3. Tag the merge commit on `main` and push the tag:

   ```sh
   git checkout main && git pull
   git tag -a v0.4.0 -m "Release 0.4.0"
   git push origin v0.4.0
   ```

The tag starts `.github/workflows/release.yml`, which:

1. Fails fast unless the tag equals `v<version>` of every published package and
   the newest changelog release, and that release has notes
   (`release.mjs verify-tag`).
2. Runs the full `pnpm check` (the same workflow as PRs).
3. Writes the release notes from the changelog section, and fails if the
   `NPM_TOKEN` secret is empty.
4. Publishes every package except create-app with `pnpm -r publish`, which goes
   in dependency order and skips versions npm already has, so a rerun after a
   partial failure is safe. Then publishes create-app on its own, last: its
   templates depend on the others, so it never goes live before them.
5. Waits until every tarball downloads (`release.mjs wait-for-npm`). npm serves
   the new metadata minutes before the tarballs, so installing straight away can 404.
6. Creates the GitHub release from the notes.

### One-time setup

The workflow publishes with the `NPM_TOKEN` repository secret: an npm granular
access token with read and write access to the `@comet-speedtest` scope. Give it
access to the whole scope, not just the existing packages, so it can create new
ones: 0.4.0 publishes `@comet-speedtest/widget` and `@comet-speedtest/mock` for
the first time.

```sh
gh secret set NPM_TOKEN
```

npm's granular write tokens expire (90 days at most). When the token expires,
the publish step fails with a 401 or 404. Create a new token with the same
access on npmjs.com, run `gh secret set NPM_TOKEN` again, and rerun the failed
workflow; versions already on npm are skipped.

## What `pnpm check` proves about the packages

`pnpm check` ends with `pnpm test:packages` (`scripts/test-packages.mjs`), which
checks what users install rather than the workspace source:

1. Packs every published package from a clean `dist`. Each `prepack` builds what
   it ships, and core, widget, mock and production fail the pack if any `main`, `types` or
   `exports` target is missing (`scripts/check-package-entries.mjs`). The widget
   build also fails if its `styles.css` has a rule outside
   `@scope (.comet) to (.ls-slot > *)`.
2. Installs the core and widget tarballs into a consumer project,
   type-checks `docs/npm-smoke/consumer.ts` and `widget-consumer.tsx` with
   `NodeNext` resolution and `skipLibCheck` off, imports every JS `exports` entry
   in Node, checks the widget stylesheet and its font ship, and checks the
   declaration maps.
3. Runs the packed `create-comet-speedtest-app` in every mode, installs each
   generated project, and runs its `check` (and `build` for the deployable one).
   Source and core projects must import `@comet-speedtest/mock` and must not
   install `@comet-speedtest/production`.
   Then empties `targets.upload` and checks that `check` fails.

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
pnpm -r --filter "./packages/*" --filter "!@comet-speedtest/create-app" publish --access public
pnpm --filter @comet-speedtest/create-app publish --access public
node scripts/release.mjs wait-for-npm
```

Then tag and create the GitHub release as above.

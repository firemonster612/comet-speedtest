# @comet-speedtest/create-app

Create a Comet speed test project:

```sh
pnpm create @comet-speedtest/app my-speedtest
```

You can also run the create command with another package manager:

```sh
npm create @comet-speedtest/app@latest my-speedtest
yarn create @comet-speedtest/app my-speedtest
bun create @comet-speedtest/app my-speedtest
```

The command can create:

- a deployable configured app with no source code exposed.
- a source app that owns the app shell and renders `@comet-speedtest/widget`.
- a minimal core-library example for building a custom client.

## Options

In an interactive terminal the command prompts for anything a flag does not
set. Otherwise it uses the defaults below, and the project name is required.
Run `create-comet-speedtest-app --help` for the same reference.

| Flag                               | Effect                                                                | Default                                              |
| ---------------------------------- | --------------------------------------------------------------------- | ---------------------------------------------------- |
| `--deploy`, `--deployable`         | Deployable configured app                                             | Yes                                                  |
| `--source`                         | Source app: editable app shell in `src/`, UI from the widget package  |                                                      |
| `--core`                           | Minimal custom app using the core library                             |                                                      |
| `--pm`, `--package-manager <name>` | `pnpm`, `npm`, `yarn`, or `bun` for the generated project             | The package manager running the command, else `pnpm` |
| `--nginx`                          | Same-origin NGINX endpoints, with the NGINX example in `deploy/nginx` | Off: endpoint URLs are placeholders                  |
| `--no-nginx`                       | Skip the NGINX example files                                          |                                                      |
| `--install`, `--no-install`        | Install dependencies                                                  | `--install`                                          |
| `--git`, `--no-git`                | Initialize a git repository                                           | `--git`                                              |
| `-y`, `--yes`                      | Accept defaults for any prompt a flag does not set                    |                                                      |
| `-h`, `--help`                     | Show usage                                                            |                                                      |

A scripted run:

```sh
pnpm create @comet-speedtest/app my-speedtest --deploy --nginx --pm pnpm --no-git --yes
```

With `npm create`, put `--` before the flags so npm passes them through:

```sh
npm create @comet-speedtest/app@latest my-speedtest -- --deploy --no-git
```

## Speed test endpoints

Every generated project reads its download, upload, and latency URLs from
`public/comet.config.json`, and each one needs a real server behind it. Serve
those endpoints over **HTTPS with HTTP/2** (recommended; HTTP/1.1 works as a
fallback via `xhr-chunked` but is not recommended). Every mode includes a
`dev:mock` script to exercise the UI locally against loopback endpoints before
deploying (`comet-speedtest dev --mock` in deployable projects, Vite with
`cometMockEndpoints` from `@comet-speedtest/mock` in source and core projects).
`check` and `build` never contact the endpoints. Unless you pass `--nginx` or enter your own URLs, the config holds
placeholder same-origin paths. The generated README lists the next steps and
links the
[endpoint contract](https://github.com/firemonster612/comet-speedtest/blob/main/docs/library/config.md#targets)
and the
[NGINX example](https://github.com/firemonster612/comet-speedtest/tree/main/examples/nginx).

Generated source and core projects use `oxfmt` and `oxlint` regardless of package
manager.

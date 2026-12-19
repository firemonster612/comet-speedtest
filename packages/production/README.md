# @comet-speedtest/production

CLI commands and the bundled static production app used by projects created with
`pnpm create @comet-speedtest/app`.

The package exposes commands, not React components:

| Command                   | Effect                                                        |
| ------------------------- | ------------------------------------------------------------- |
| `comet-speedtest dev`     | Serve the bundled app with the project `public/` files on top |
| `comet-speedtest check`   | Validate the structure of `public/comet.config.json`          |
| `comet-speedtest build`   | Run `check`, then copy the app and `public/` into `dist/`     |
| `comet-speedtest preview` | Serve `dist/`                                                 |
| `comet-speedtest --help`  | Show usage (also `-h` or `help`)                              |

| Option          | Effect                                                  | Default                         |
| --------------- | ------------------------------------------------------- | ------------------------------- |
| `--host <host>` | Host for `dev`/`preview`                                | `0.0.0.0` (`127.0.0.1` w/ mock) |
| `--port <port>` | Port for `dev`/`preview`                                | `4173`                          |
| `--root <path>` | Project root                                            | Current directory               |
| `--mock`        | Serve isolated local speed test endpoints in `dev` mode | Off                             |

Projects provide runtime files in `public/`, especially
`public/comet.config.json`.

`--mock` serves the endpoints from
[`@comet-speedtest/mock`](https://github.com/firemonster612/comet-speedtest/tree/main/packages/mock#readme).
For your own Vite app, install that package and add its `cometMockEndpoints()`
plugin.

`dev` and `preview` serve static files by default. Pass `--mock` (`comet-speedtest dev --mock`)
to exercise the UI locally against built-in loopback endpoints before standing up
real endpoints. For production, host speed test endpoints over **HTTPS with HTTP/2**
(recommended; HTTP/1.1 works as a fallback via `xhr-chunked` but is not
recommended). `check` validates the config structure without contacting them.
See the
[endpoint contract](https://github.com/firemonster612/comet-speedtest/blob/main/docs/library/config.md#targets).

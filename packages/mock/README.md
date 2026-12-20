# @comet-speedtest/mock

Local loopback speed test endpoints for trying a Comet UI before you have real
ones. Nothing leaves the machine: target profiles and result submission are
disabled. Node only, no runtime dependencies.

```sh
pnpm add -D @comet-speedtest/mock
```

## Vite plugin

`cometMockEndpoints()` serves the endpoints from the Vite dev server. Enable it
for a `mock` mode so normal `dev` still uses your real targets:

```ts
import { cometMockEndpoints } from "@comet-speedtest/mock";
import { defineConfig } from "vite";

export default defineConfig(({ mode }) => ({
  plugins: mode === "mock" ? [cometMockEndpoints()] : [],
}));
```

```sh
vite --mode mock
```

It logs one line at startup. Pass `{ root }` if `public/comet.config.json` is not
under Vite's `root`.

## What it serves

On every request it re-reads `public/comet.config.json`, so edits apply without
a restart. A malformed file answers `/comet.config.json` with a 500 naming it.

- `GET /comet.config.json`: your config with `targets` set to local paths,
  `targetProfiles` emptied, `targetSelection` cleared and
  `result.submitUrl: null`.
- Download (`targets.download`'s path, default `/speedtest/download/large.bin`):
  64 MiB of bytes.
- Upload (`targets.upload`'s path, default `/speedtest/upload`): drains
  `PUT`/`POST` bodies and answers 204; `GET`/`HEAD` answer 204. Uploads the
  browser aborts end quietly. XHR uploads use `PUT` here; see
  [upload method](../../docs/library/config.md#upload-method).
- `GET /speedtest/upload/receipts?cometTest=<id>` reports the cumulative payload
  bytes read for the ID across uploads, the latest read time and the current
  server time. The mock advertises this path as `targets.uploadReceipts`.
  Malformed IDs return 400. Unknown or expired IDs return 404.
- Latency (`targets.latency`'s path, else the download path, else
  `/speedtest/latency`): 204 after about 12 ms.

A target that is an absolute URL (`https://…`) is served on that endpoint's
default path instead.

## Node servers

`handleMockRequest(request, response, pathname, root)` answers one request from
any `node:http` server and resolves `false` when the path isn't a mock endpoint.
`readMockContext(root)` returns the paths it will serve. The
`comet-speedtest dev --mock` command in `@comet-speedtest/production` uses both.

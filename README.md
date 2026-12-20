# Comet

Browser-first internet speed test toolkit and deployable web app.

`@comet-speedtest/core` measures throughput and latency, grades bufferbloat and scores connection quality. The production app builds a branded static site from a single JSON file.

See [Known limits](docs/library/core.md#known-limits) for what packet loss, high latency, CPU limits and temporary speed boosts can do to a result.

## Pick your path

| Goal                                               | Start with                                                                                     |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Branded speed test site, config-only (no app code) | `pnpm create @comet-speedtest/app my-speedtest` (Deployable)                                   |
| Branded speed test site with an editable app shell | `pnpm create @comet-speedtest/app my-speedtest --source`                                       |
| Comet's UI in your own React app                   | `pnpm add @comet-speedtest/widget @comet-speedtest/core` ([README](packages/widget/README.md)) |
| Custom React client                                | `pnpm add @comet-speedtest/core` (`@comet-speedtest/core/react`)                               |
| Custom vanilla / Vue / Svelte client               | `pnpm add @comet-speedtest/core`                                                               |

## Quick start: deployable app

```sh
pnpm create @comet-speedtest/app my-speedtest
cd my-speedtest
pnpm dev:mock   # run locally against built-in loopback endpoints
```

Edit `public/comet.config.json` to change branding, theme, copy, endpoints, target profiles, and result submission without rebuilding the app. Reference the bundled JSON Schema (`@comet-speedtest/core/schema.json`) for editor autocomplete. See [A realistic /comet.config.json](docs/library/config.md#a-realistic-cometconfigjson) for a full example.

Once `public/comet.config.json` points at your real endpoints:

```sh
pnpm check      # validate config structure (does not hit endpoints)
pnpm build      # output static site to dist/
pnpm preview    # preview dist/ locally
```

## Quick start: library

Install `@comet-speedtest/core`. It also loads and validates `comet.config.json`. Add `@comet-speedtest/mock` as a dev dependency to try your UI against local loopback endpoints:

```sh
pnpm add @comet-speedtest/core
```

Works in Vite, Webpack, Next.js (client components), and other bundlers with zero worker configuration.

### Vanilla / any framework

```ts
import { createSpeedTest } from "@comet-speedtest/core";

const speedTest = createSpeedTest({
  targets: {
    download: "https://speed.example.com/speedtest/download/large.bin",
    upload: "https://speed.example.com/speedtest/upload",
    latency: "https://speed.example.com/speedtest/latency",
  },
});

const unsubscribe = speedTest.subscribe((state, event) => {
  console.log(event.type, state.phase, state.latestSample?.bitsPerSecond);
});

const outcome = await speedTest.run();
unsubscribe();

if (outcome.ok) {
  console.log(outcome.result);
}
```

### React (`@comet-speedtest/core/react`)

```tsx
import { useSpeedTest } from "@comet-speedtest/core/react";

export function SpeedTestButton() {
  const { state, result, error, start, stop } = useSpeedTest({
    targets: {
      download: "/speedtest/download/large.bin",
      upload: "/speedtest/upload",
      latency: "/speedtest/latency",
    },
  });

  const running = state.status === "running";
  return (
    <div>
      <button onClick={() => (running ? stop() : void start())}>
        {running ? "Stop" : "Start"}
      </button>
      {result?.download ? (
        <p>{(result.download.bitsPerSecond / 1e6).toFixed(1)} Mbps down</p>
      ) : null}
      {error ? <p>{error.message}</p> : null}
    </div>
  );
}
```

## Endpoints, HTTP/2, and HTTP/1.1

Serve your app and test endpoints over **HTTPS with HTTP/2** (recommended). Browsers only stream a `fetch` request body over HTTP/2 or later, and that is what lets the `fetch-stream` transport send each upload as one continuous request. **HTTP/1.1 still works automatically** through the `xhr-chunked` fallback.

The upload transport is the browser request API Comet uses; the browser negotiates the HTTP version for either one. Configure it under `test.upload` in `comet.config.json` or `createSpeedTest(...)`:

| Mode                            | Config                                            | Behavior                                                                                                            |
| ------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Auto with fallback (default)    | `transport: "auto", allowFallback: true`          | Uses `fetch-stream` (a streamed `fetch` body) where the browser and connection support it, otherwise `xhr-chunked`. |
| XHR only (`xhr-chunked`)        | `transport: "xhr-chunked"`                        | Uploads in sized chunks with `XMLHttpRequest` and never tries `fetch-stream`.                                       |
| Streaming only (`fetch-stream`) | `transport: "fetch-stream", allowFallback: false` | Fails with `transport-unsupported` or `upload-failed` instead of falling back. Needs HTTP/2 or later.               |

See [examples/nginx](examples/nginx) for a ready-to-adapt HTTPS + HTTP/2 NGINX configuration (which also accepts HTTP/1.1 clients automatically) and [docs/library/config.md](docs/library/config.md#targets) for the full endpoint and CORS contract.

## Packages

| Package                       | Role                                                                                                                                                                                        | Docs                                                                                                       |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `@comet-speedtest/core`       | Speed test engine, runtime config (JSON Schema at `/schema.json`, editor fields at `/fields`), React hook (`/react`), diagnostics (`/diagnostics`), deterministic test adapter (`/testing`) | [README](packages/core/README.md) · [Guide](docs/library/core.md) · [Config guide](docs/library/config.md) |
| `@comet-speedtest/mock`       | Local loopback speed test endpoints: Vite plugin and Node request handler                                                                                                                   | [README](packages/mock/README.md)                                                                          |
| `@comet-speedtest/widget`     | `SpeedTestWidget` React component with prebuilt, scoped CSS (no Tailwind needed)                                                                                                            | [README](packages/widget/README.md)                                                                        |
| `@comet-speedtest/production` | `comet-speedtest` CLI (`dev`, `dev --mock`, `check`, `build`, `preview`) and bundled app                                                                                                    | [README](packages/production/README.md)                                                                    |
| `@comet-speedtest/create-app` | Project scaffolding CLI (`deployable`, `source`, `core`)                                                                                                                                    | [README](packages/create-app/README.md)                                                                    |

Internal workspace packages (not published): `apps/production` (deployable app source, and the app shell `--source` projects start from) and `apps/playground` (live config workbench).

## Contributing and local development

```sh
pnpm install
pnpm dev            # playground workbench (live config editor + widget preview)
pnpm dev:prod       # static production app
pnpm check          # format, lint, dead-code, guardrails, typecheck, unit, build, browser, package smoke
```

See [CONTRIBUTING.md](CONTRIBUTING.md), [CHANGELOG.md](CHANGELOG.md), and [LICENSE](LICENSE) (MIT).

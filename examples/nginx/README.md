# Comet Nginx Example

This directory contains reference snippets for hosting the static production app
and byte-serving endpoints over **HTTPS with HTTP/2** (the recommended
deployment setup).

## Why HTTP/2 is the sweet spot

| Protocol                     | Status                                         | Why                                                                                                                                                                                                                                                                                                             |
| ---------------------------- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **HTTP/2 (HTTPS / TLS 1.3)** | **Recommended**                                | Enables Chromium's native `fetch-stream` upload with zero runtime fallback, multiplexes parallel workers without HTTP/1.1's 6-connection-per-origin browser cap, and runs TLS at multi-gigabit speeds via hardware AES.                                                                                         |
| **HTTP/1.1**                 | **Fallback only (not recommended)**            | Works automatically via Comet's `xhr-chunked` upload fallback, but Chromium must fail `fetch-stream` before retrying, connections cap at 6 per origin, and plain HTTP is exposed to proxy/middlebox buffering.                                                                                                  |
| **HTTP/3 (QUIC)**            | **Not recommended for max-throughput origins** | User-space UDP/QUIC crypto adds heavy per-packet CPU overhead that caps multi-gigabit speed tests well below HTTP/2 (in local Chromium + Nginx 1.30 benchmarks, HTTP/2 measured ~2.9 Gbps down / ~2.4 Gbps up vs HTTP/3's ~564 Mbps down / ~323 Mbps up). Keep `Alt-Svc: h3` off on dedicated speed test hosts. |

## Files

- `nginx.conf`: HTTPS + HTTP/2 same-origin site (plus HTTP -> HTTPS redirect).
- `upload-discard.conf`: Nginx location snippet streaming upload bodies without
  disk buffering (`proxy_http_version 1.1`, `proxy_request_buffering off`).
- `upload-discard-server.mjs`: tiny zero-dependency loopback sink that drains
  the full request body before returning `204`.
- `cors.conf`: CORS headers if you host endpoints on a different origin.

## Production Asset Layout

```text
/usr/share/nginx/html/
  index.html
  assets/
  comet.config.json
  brand/
  speedtest/
    download/
      large.bin
```

Create the download file before running a real test:

```sh
mkdir -p /usr/share/nginx/html/speedtest/download
truncate --size 10G /usr/share/nginx/html/speedtest/download/large.bin
```

Install the snippets at the paths referenced by `nginx.conf`:

```sh
install -D -m 0644 upload-discard.conf /etc/nginx/snippets/comet-upload-discard.conf
install -D -m 0644 cors.conf /etc/nginx/snippets/comet-cors.conf
```

Start the loopback upload discard service (for example under systemd):

```sh
node upload-discard-server.mjs
```

For cross-origin endpoint hosting, include `cors.conf` inside the speed test
locations and set the allowed origin to the production app origin.

## Why upload endpoints must drain the body

HTTP/2 streaming uploads (`fetch-stream`) send an open-ended request body until
the measurement phase ends. A bare Nginx `return 204;` answers in the rewrite
phase before reading the body, which aborts the HTTP/2 stream in milliseconds.
`upload-discard.conf` streams bytes with `proxy_request_buffering off` to
`upload-discard-server.mjs` (or any custom Go/Rust/Node handler that reads the
body to EOF before replying `204`), avoiding temp-file writes to disk. The
upload location must also answer `HEAD` (the run's reachability probe); a
handler that only allows `POST`/`PUT` makes the browser log a `403`/`405`.

## HTTP/1.1 fallback (not recommended)

If you must test behind a legacy HTTP/1.1-only proxy or local dev server where
TLS is not yet configured, you can replace the `listen 443 ssl; http2 on;`
directives with `listen 80;` and drop the redirect block. Comet's engine will
automatically fall back to `xhr-chunked` uploads, and record the fallback in
`result.diagnostics.fallbackReasons`. Migrate to HTTPS + HTTP/2 before shipping
to users.

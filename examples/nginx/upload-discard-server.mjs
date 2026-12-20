#!/usr/bin/env node
/**
 * Minimal zero-dependency HTTP upload discard backend for Comet speed tests.
 *
 * Drains every byte of each PUT or POST body in memory and replies 204 only after the
 * client finishes (or stops) streaming. Required behind Nginx with
 * `proxy_request_buffering off` so HTTP/2 fetch-stream uploads are not aborted
 * early by an immediate `return 204;`.
 */
import { createServer } from "node:http";

const host = process.env.HOST ?? "127.0.0.1";
const port = Number(process.env.PORT ?? 9080);

const server = createServer((req, res) => {
  req.resume();
  req.on("end", () => {
    res.writeHead(204, { "cache-control": "no-store" });
    res.end();
  });
});

server.listen(port, host, () => {
  console.log(`Comet upload discard backend listening on http://${host}:${port}`);
});

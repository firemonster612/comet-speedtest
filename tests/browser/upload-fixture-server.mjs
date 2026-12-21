// A real upload endpoint for the browser tests. Playwright's Firefox does not
// intercept XHR sent from a Web Worker, so `page.route` can't fake the upload
// target the way it fakes the others. GET /uploads lists the uploads received
// so far as "METHOD /path".
//
// The port after it serves the same over HTTPS with HTTP/1.1 only, as behind a
// TLS-inspecting proxy, on a throwaway self-signed certificate.
//
// Paths under /no-tao/ leave out Timing-Allow-Origin, so the page can't read
// the protocol, as on a cross-origin HTTPS server, and plans HTTP/2.
//
// Other paths accept POST, and CORS leaves PUT out. Paths under /put/<mode>/
// treat PUT differently:
// - both: accepts PUT and POST;
// - 405: allows PUT in CORS but answers it with 405;
// - no-cors: accepts PUT but leaves it out of CORS, so the preflight fails;
// - reset: drops the connection on PUT;
// - hang: never answers PUT.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createTlsServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { handleMockRequest } from "../../packages/mock/src/index.js";

const port = Number(process.env.UPLOAD_FIXTURE_PORT ?? 4175);
const uploads = [];

async function handle(request, response) {
  const url = new URL(request.url ?? "/", "http://localhost");
  const noTao = url.pathname.startsWith("/no-tao/");
  const pathname = noTao ? url.pathname.slice("/no-tao".length) : url.pathname;
  const mode = /^\/put\/([^/]+)\//.exec(pathname)?.[1];
  const allowPut = mode !== undefined && mode !== "no-cors";
  response.setHeader("access-control-allow-origin", "*");
  response.setHeader(
    "access-control-allow-methods",
    allowPut ? "GET, HEAD, POST, PUT, OPTIONS" : "GET, HEAD, POST, OPTIONS",
  );
  response.setHeader("access-control-allow-headers", "content-type");
  if (!noTao) response.setHeader("timing-allow-origin", "*");
  if (
    pathname.startsWith("/speedtest/") &&
    (await handleMockRequest(request, response, pathname, process.cwd()))
  )
    return;
  if (request.method === "GET" && pathname === "/data") {
    response.end(Buffer.alloc(65536, 1));
    return;
  }
  if (request.method === "GET" && pathname === "/uploads") {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(uploads));
    return;
  }
  if (request.method === "POST" || request.method === "PUT") {
    uploads.push(`${request.method} ${pathname}`);
  }
  if (request.method === "PUT" && mode === "reset") {
    request.socket.destroy();
    return;
  }
  if (request.method === "PUT" && mode === "hang") {
    request.resume();
    return;
  }
  request.resume();
  request.on("end", () => {
    response.writeHead(request.method === "PUT" && mode === "405" ? 405 : 204);
    response.end();
  });
}

createServer(handle).listen(port, "127.0.0.1");

const tls = mkdtempSync(join(tmpdir(), "comet-upload-tls-"));
execFileSync(
  "openssl",
  [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-days",
    "1",
    "-subj",
    "/CN=127.0.0.1",
  ].concat(["-keyout", join(tls, "key.pem"), "-out", join(tls, "cert.pem")]),
  { stdio: "ignore" },
);
createTlsServer(
  {
    key: readFileSync(join(tls, "key.pem")),
    cert: readFileSync(join(tls, "cert.pem")),
  },
  handle,
).listen(port + 1, "127.0.0.1");

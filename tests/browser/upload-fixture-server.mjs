// A real upload endpoint for the browser tests. Playwright's Firefox does not
// intercept XHR sent from a Web Worker, so `page.route` can't fake the upload
// target the way it fakes the others. GET /uploads lists the uploads received
// so far as "METHOD /path".
//
// Other paths accept POST, and CORS leaves PUT out. Paths under /put/<mode>/
// treat PUT differently:
// - both: accepts PUT and POST;
// - 405: allows PUT in CORS but answers it with 405;
// - no-cors: accepts PUT but leaves it out of CORS, so the preflight fails;
// - reset: drops the connection on PUT;
// - hang: never answers PUT.
import { createServer } from "node:http";

import { handleMockRequest } from "../../packages/mock/src/index.js";

const port = Number(process.env.UPLOAD_FIXTURE_PORT ?? 4175);
const uploads = [];

createServer(async (request, response) => {
  const { pathname } = new URL(request.url ?? "/", "http://localhost");
  const mode = /^\/put\/([^/]+)\//.exec(pathname)?.[1];
  const allowPut = mode !== undefined && mode !== "no-cors";
  response.setHeader("access-control-allow-origin", "*");
  response.setHeader(
    "access-control-allow-methods",
    allowPut ? "GET, HEAD, POST, PUT, OPTIONS" : "GET, HEAD, POST, OPTIONS",
  );
  response.setHeader("access-control-allow-headers", "content-type");
  response.setHeader("timing-allow-origin", "*");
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
}).listen(port, "127.0.0.1");

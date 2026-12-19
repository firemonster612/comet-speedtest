import { handleMockRequest } from "./endpoints.js";

export { handleMockRequest, readMockContext } from "./endpoints.js";

export function cometMockEndpoints(options = {}) {
  let root = options.root;
  return {
    name: "comet-mock-endpoints",
    apply: "serve",
    configResolved(config) {
      root ??= config.root;
    },
    configureServer(server) {
      const projectRoot = root ?? server.config.root;
      server.config.logger.info(
        "Comet mock endpoints: speed test targets served locally; target profiles and result submission disabled.",
      );
      server.middlewares.use((request, response, next) => {
        const url = new URL(request.url ?? "/", "http://localhost");
        handleMockRequest(request, response, url.pathname, projectRoot)
          .then((handled) => {
            if (!handled) {
              next();
            }
          })
          .catch(next);
      });
    },
  };
}

import type { IncomingMessage, ServerResponse } from "node:http";

export interface CometMockEndpointsOptions {
  root?: string;
}

export interface CometMockEndpointsPlugin {
  name: string;
  apply: "serve";
  configResolved(config: { root: string }): void;
  configureServer(server: {
    config: { root: string; logger: { info(message: string): void } };
    middlewares: {
      use(
        fn: (
          req: IncomingMessage,
          res: ServerResponse,
          next: (err?: unknown) => void,
        ) => void,
      ): void;
    };
  }): void;
}

export function cometMockEndpoints(
  options?: CometMockEndpointsOptions,
): CometMockEndpointsPlugin;

export interface CometMockContext {
  /** Pathnames the mock answers on, read from `public/comet.config.json`. */
  paths: { download: string; upload: string; uploadReceipts: string; latency: string };
  /** The project config with local targets, no target profiles and no result submission. */
  configJson: string;
}

/** Reads `<root>/public/comet.config.json` and resolves the mock's endpoint paths. */
export function readMockContext(root: string): Promise<CometMockContext>;

/**
 * Answers `request` if `pathname` is `/comet.config.json` or a mock endpoint
 * (re-reading the project config each time). Resolves `false` when it did not
 * handle the request.
 */
export function handleMockRequest(
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  root: string,
): Promise<boolean>;

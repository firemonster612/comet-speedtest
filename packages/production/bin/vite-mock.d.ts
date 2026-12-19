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

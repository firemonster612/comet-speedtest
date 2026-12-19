import { defineConfig } from "vitest/config";

import { workspaceSourceAliases } from "../../workspace-vite-aliases";

export default defineConfig({
  resolve: {
    alias: workspaceSourceAliases,
  },
  test: {
    environment: "node",
    // Trace recorders run only under `pnpm formal` (vitest.trace.config.ts).
    exclude: ["dist/**", "node_modules/**", "src/**/*.trace.test.ts"],
  },
});

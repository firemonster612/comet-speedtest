import { defineConfig } from "vitest/config";

// Trace recorders for formal/*/ trace validation. Only `pnpm formal` runs them,
// with --root pointing at this package or at a patched copy of its src.
export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.trace.test.ts"],
  },
});

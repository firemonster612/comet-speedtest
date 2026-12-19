import { defineConfig } from "vitest/config";

// Trace recorders for formal/*/ trace validation. Only `pnpm formal` runs them,
// with --root pointing at this package or at a patched copy of its src.
export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.trace.test.ts"],
    // A patched copy of the code may leave a promise rejection unhandled; that
    // is behaviour under test, and trace validation judges it, not the runner.
    dangerouslyIgnoreUnhandledErrors: true,
  },
});

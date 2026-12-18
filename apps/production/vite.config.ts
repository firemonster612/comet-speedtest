import { cometMockEndpoints } from "@comet-speedtest/production/vite-mock";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

import { workspaceSourceAliases } from "../../workspace-vite-aliases";

export default defineConfig({
  // Tailwind only compiles the widget's source stylesheet, aliased below. The
  // app's own styles are plain CSS.
  plugins: [react(), tailwindcss(), cometMockEndpoints()],
  resolve: {
    alias: workspaceSourceAliases,
  },
  build: {
    sourcemap: true,
  },
});

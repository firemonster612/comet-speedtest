import { cometMockEndpoints } from "@comet-speedtest/mock";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

import {
  workspaceSourceAliases,
  workspaceWidgetAliases,
} from "../../workspace-vite-aliases";

export default defineConfig(({ command }) => ({
  // Tailwind only compiles the widget's source stylesheet, aliased below. The
  // app's own styles are plain CSS.
  plugins: [react(), tailwindcss(), cometMockEndpoints()],
  resolve: {
    // The core package build supplies the bundled worker sources.
    alias: command === "build" ? workspaceWidgetAliases : workspaceSourceAliases,
  },
  build: {
    sourcemap: true,
  },
}));

import { cometMockEndpoints } from "@comet-speedtest/mock";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

import { workspaceSourceAliases } from "../../workspace-vite-aliases";

const mock = cometMockEndpoints();

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    { ...mock, configurePreviewServer: mock.configureServer },
  ],
  resolve: {
    alias: workspaceSourceAliases,
  },
  build: {
    chunkSizeWarningLimit: 600,
    sourcemap: true,
  },
});

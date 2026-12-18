import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { AliasOptions } from "vite";

const workspaceRoot = fileURLToPath(new URL(".", import.meta.url));

export const workspaceSourceAliases: AliasOptions = [
  // The widget's source stylesheet needs Tailwind: apps that alias it to source
  // add @tailwindcss/vite. Published consumers get the prebuilt dist/styles.css.
  {
    find: /^@comet-speedtest\/widget\/styles\.css$/,
    replacement: resolve(workspaceRoot, "packages/widget/src/styles.css"),
  },
  // Workspace-only: the playground reuses widget internals the package doesn't export.
  {
    find: /^@comet-speedtest\/widget\/src\/(.+)$/,
    replacement: resolve(workspaceRoot, "packages/widget/src/$1"),
  },
  {
    find: "@comet-speedtest/widget",
    replacement: resolve(workspaceRoot, "packages/widget/src/index.ts"),
  },
  {
    find: /^@comet-speedtest\/core\/diagnostics$/,
    replacement: resolve(workspaceRoot, "packages/core/src/diagnostics.ts"),
  },
  {
    find: /^@comet-speedtest\/core\/react$/,
    replacement: resolve(workspaceRoot, "packages/core/src/react.ts"),
  },
  {
    find: /^@comet-speedtest\/core\/testing$/,
    replacement: resolve(workspaceRoot, "packages/core/src/testing.ts"),
  },
  {
    find: "@comet-speedtest/core",
    replacement: resolve(workspaceRoot, "packages/core/src/index.ts"),
  },
  {
    find: /^@comet-speedtest\/config\/fields$/,
    replacement: resolve(workspaceRoot, "packages/config/src/fields.ts"),
  },
  {
    find: "@comet-speedtest/config",
    replacement: resolve(workspaceRoot, "packages/config/src/index.ts"),
  },
];

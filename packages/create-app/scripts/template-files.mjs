import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

export async function writeSourceProjectFiles(root, ctx) {
  const { versions, catalogVersion, endpointSetupSection } = ctx;
  await writeJson(resolve(root, "package.json"), {
    name: "__PROJECT_NAME__",
    private: true,
    type: "module",
    scripts: {
      dev: "vite --host 0.0.0.0",
      build: "tsc -b && vite build",
      preview: "vite preview --host 0.0.0.0",
      lint: "oxlint src vite.config.ts oxlint.config.ts",
      "lint:fix": "oxlint --fix src vite.config.ts oxlint.config.ts",
      fmt: "oxfmt",
      "fmt:check": "oxfmt --check",
      test: "vitest run --passWithNoTests",
      typecheck: "tsc -b --pretty false",
      check:
        "__RUN_SCRIPT__ fmt:check && __RUN_SCRIPT__ lint && __RUN_SCRIPT__ typecheck && __RUN_SCRIPT__ test && __RUN_SCRIPT__ build",
    },
    dependencies: {
      "@base-ui/react": catalogVersion("@base-ui/react"),
      "@comet-speedtest/config": `^${versions.config}`,
      "@comet-speedtest/core": `^${versions.core}`,
      "class-variance-authority": catalogVersion("class-variance-authority"),
      clsx: catalogVersion("clsx"),
      "lucide-react": catalogVersion("lucide-react"),
      react: catalogVersion("react"),
      "react-dom": catalogVersion("react-dom"),
      "tailwind-merge": catalogVersion("tailwind-merge"),
    },
    devDependencies: {
      "@tailwindcss/vite": catalogVersion("@tailwindcss/vite"),
      "@types/node": catalogVersion("@types/node"),
      "@types/react": catalogVersion("@types/react"),
      "@types/react-dom": catalogVersion("@types/react-dom"),
      "@vitejs/plugin-react": catalogVersion("@vitejs/plugin-react"),
      oxfmt: catalogVersion("oxfmt"),
      oxlint: catalogVersion("oxlint"),
      "oxlint-tsgolint": catalogVersion("oxlint-tsgolint"),
      tailwindcss: catalogVersion("tailwindcss"),
      typescript: catalogVersion("typescript"),
      vite: catalogVersion("vite"),
      vitest: catalogVersion("vitest"),
    },
    packageManager: "__PACKAGE_MANAGER__",
  });
  await writeReactFrontendFiles(root, ctx.oxfmtConfig);
  await writeFile(
    resolve(root, "README.md"),
    `# COMET_PROJECT_NAME

Source Comet speed test app.

The Comet UI source has been copied into \`src/comet-ui\`. It is now your code to
modify. The app still uses \`@comet-speedtest/core\` and
\`@comet-speedtest/config\` for measurement and runtime config.

## Commands

\`\`\`sh
__RUN_SCRIPT__ dev
__RUN_SCRIPT__ check
__RUN_SCRIPT__ build
__RUN_SCRIPT__ preview
\`\`\`

- \`dev\` starts Vite for local development.
- \`check\` runs formatting, linting, typechecking, tests, and a production build.
- \`build\` creates the static production bundle in \`dist\`.
- \`preview\` serves the built app locally.

## Project layout

- \`src/main.tsx\` boots the app.
- \`src/comet-ui\` contains the copied Comet UI source. Edit this directory when
  changing layout, styling, labels, or controls.
- \`public/comet.config.json\` controls branding, endpoint URLs, target
  selection, and result submission at runtime.
- \`public/logo.svg\` and \`public/favicon.svg\` are the default brand assets.
- \`deploy/nginx\` is present when you chose the NGINX examples during creation.

${endpointSetupSection}
## Source ownership

This template intentionally gives you the UI source instead of depending on a
Comet UI package. Treat \`src/comet-ui\` as application code: rename files,
delete parts you do not need, and adapt it to your product.
`,
  );
}

export async function writeCoreProjectFiles(root, ctx) {
  const { versions, catalogVersion, endpointSetupSection } = ctx;
  await writeJson(resolve(root, "package.json"), {
    name: "__PROJECT_NAME__",
    private: true,
    type: "module",
    scripts: {
      dev: "vite --host 0.0.0.0",
      build: "tsc -b && vite build",
      preview: "vite preview --host 0.0.0.0",
      lint: "oxlint src vite.config.ts oxlint.config.ts",
      "lint:fix": "oxlint --fix src vite.config.ts oxlint.config.ts",
      fmt: "oxfmt",
      "fmt:check": "oxfmt --check",
      typecheck: "tsc -b --pretty false",
      check:
        "__RUN_SCRIPT__ fmt:check && __RUN_SCRIPT__ lint && __RUN_SCRIPT__ typecheck && __RUN_SCRIPT__ build",
    },
    dependencies: {
      "@comet-speedtest/config": `^${versions.config}`,
      "@comet-speedtest/core": `^${versions.core}`,
    },
    devDependencies: {
      "@types/node": catalogVersion("@types/node"),
      oxfmt: catalogVersion("oxfmt"),
      oxlint: catalogVersion("oxlint"),
      "oxlint-tsgolint": catalogVersion("oxlint-tsgolint"),
      typescript: catalogVersion("typescript"),
      vite: catalogVersion("vite"),
    },
    packageManager: "__PACKAGE_MANAGER__",
  });
  await writeCoreFrontendFiles(root, ctx.oxfmtConfig);
  await writeFile(
    resolve(root, "README.md"),
    `# COMET_PROJECT_NAME

Minimal Comet core-library example. This project is for building your own speed
test UI with \`@comet-speedtest/core\` and \`@comet-speedtest/config\`.

## Commands

\`\`\`sh
__RUN_SCRIPT__ dev
__RUN_SCRIPT__ check
__RUN_SCRIPT__ build
__RUN_SCRIPT__ preview
\`\`\`

- \`dev\` starts Vite for local development.
- \`check\` runs formatting, linting, typechecking, and a production build.
- \`build\` creates the static production bundle in \`dist\`.
- \`preview\` serves the built app locally.

## Project layout

- \`src/main.ts\` is the complete minimal example. It loads runtime config,
  creates a speed test, listens for progress events, and prints the final
  outcome.
- \`public/comet.config.json\` controls endpoint URLs, target selection, and
  result submission at runtime.
- \`public/logo.svg\` and \`public/favicon.svg\` are placeholder brand assets.
- \`deploy/nginx\` is present when you chose the NGINX examples during creation.

${endpointSetupSection}
## Building your UI

Start in \`src/main.ts\`. Keep the config loading and \`createSpeedTest(config)\`
call, then replace the example DOM updates with your own rendering layer. The
core package owns measurement behavior; this project owns everything about the
user experience around it.
`,
  );
}

async function writeReactFrontendFiles(root, oxfmtConfig) {
  await writeCommonFrontendFiles(root, {
    jsx: "react-jsx",
    oxfmtConfig,
    oxlintPlugins: ["typescript", "react", "react-hooks"],
    viteConfig: `import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const projectRoot = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  plugins: [react(), tailwindcss()],
  optimizeDeps: { exclude: ["@comet-speedtest/core"] },
  resolve: { alias: { "@": resolve(projectRoot, "src") } },
  build: { sourcemap: true },
});
`,
  });
}

async function writeCoreFrontendFiles(root, oxfmtConfig) {
  await writeCommonFrontendFiles(root, {
    oxfmtConfig,
    oxlintPlugins: ["typescript"],
    viteConfig: `import { defineConfig } from "vite";

export default defineConfig({
  optimizeDeps: { exclude: ["@comet-speedtest/core"] },
  build: { sourcemap: true },
});
`,
  });
}

async function writeCommonFrontendFiles(
  root,
  { jsx, oxfmtConfig, oxlintPlugins, viteConfig },
) {
  await writeGitignore(root);
  await writeFile(resolve(root, ".oxfmtrc.json"), oxfmtConfig);
  const compilerOptions = {
    target: "ES2022",
    useDefineForClassFields: true,
    module: "ESNext",
    lib: ["ES2022", "DOM", "DOM.Iterable"],
    moduleResolution: "Bundler",
    resolveJsonModule: true,
    isolatedModules: true,
    strict: true,
    noUncheckedIndexedAccess: true,
    exactOptionalPropertyTypes: true,
    noFallthroughCasesInSwitch: true,
    noImplicitOverride: true,
    skipLibCheck: true,
    noEmit: true,
    paths: {
      "@/*": ["./src/*"],
    },
  };
  if (jsx) {
    compilerOptions.jsx = jsx;
  }
  await writeJson(resolve(root, "tsconfig.json"), {
    compilerOptions,
    include: ["src", "vite.config.ts"],
  });
  await writeFile(resolve(root, "vite.config.ts"), viteConfig);
  await writeFile(
    resolve(root, "oxlint.config.ts"),
    `import { defineConfig } from "oxlint";

export default defineConfig({
  plugins: ${JSON.stringify(oxlintPlugins)},
});
`,
  );
}

export async function writeGitignore(root) {
  await writeFile(
    resolve(root, ".gitignore"),
    `node_modules/
dist/
dist-app/
*.log
`,
  );
}

export async function writeDefaultAssets(root) {
  await mkdir(resolve(root, "public"), { recursive: true });
  const mark = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 32" role="img" aria-label="Comet"><path fill="#5834df" d="M1 22 17 6a9 9 0 1 1 9 15L5 30l12-10-14 6 14-12Z"/></svg>\n`;
  await writeFile(resolve(root, "public/logo.svg"), mark);
  await writeFile(resolve(root, "public/favicon.svg"), mark);
}

export async function rewriteInternalUiImports(root) {
  const files = await collectFiles(root);
  for (const file of files) {
    if (!/\.(css|ts|tsx)$/.test(file)) {
      continue;
    }
    const text = await readFile(file, "utf8");
    await writeFile(
      file,
      text.replaceAll("@comet-speedtest/internal-ui", "@/comet-ui"),
    );
  }
}

export async function removeTests(root) {
  const files = (await collectFiles(root)).filter((file) =>
    /\.test\.(ts|tsx)$/.test(file),
  );
  await Promise.all(files.map((file) => rm(file, { force: true })));
}

export async function writeJson(path, value) {
  await writeFile(`${path}`, `${JSON.stringify(value, null, 2)}\n`);
}

async function collectFiles(root) {
  const entries = await readdir(root, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const path = resolve(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectFiles(path)));
    } else if (entry.isFile()) {
      files.push(path);
    }
  }
  return files;
}

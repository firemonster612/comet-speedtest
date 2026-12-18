import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { collectFiles } from "../bin/fs-utils.js";

export async function createSourceTemplate(
  root,
  { workspaceRoot, versions, catalogVersion, endpointSetupSection, oxfmtConfig },
) {
  await cp(resolve(workspaceRoot, "apps/production/src"), resolve(root, "src"), {
    recursive: true,
  });
  await cp(resolve(workspaceRoot, "internal/ui/src"), resolve(root, "src/comet-ui"), {
    recursive: true,
  });
  await removeTests(resolve(root, "src"));
  await cp(
    resolve(workspaceRoot, "apps/production/index.html"),
    resolve(root, "index.html"),
  );
  await cp(
    resolve(workspaceRoot, "apps/production/public/fonts"),
    resolve(root, "public/fonts"),
    { recursive: true },
  );
  await rewriteInternalUiImports(resolve(root, "src"));
  await writeJson(resolve(root, "package.json"), {
    name: "__PROJECT_NAME__",
    private: true,
    type: "module",
    scripts: viteScripts(true),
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
  await writeDefaultAssets(root);
}

export async function createCoreTemplate(
  root,
  { versions, catalogVersion, endpointSetupSection, oxfmtConfig },
) {
  await mkdir(resolve(root, "src"), { recursive: true });
  await mkdir(resolve(root, "public"), { recursive: true });
  await writeFile(
    resolve(root, "index.html"),
    `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>__BRAND_NAME__</title>
  </head>
  <body>
    <main>
      <h1>__BRAND_NAME__</h1>
      <button id="start" type="button">Start test</button>
      <pre id="output">Ready</pre>
    </main>
    <script type="module" src="/src/main.ts"></script>
  </body>
</html>
`,
  );
  await writeFile(
    resolve(root, "src/main.ts"),
    `import { loadAndNormalizeConfig } from "@comet-speedtest/config";
import { createSpeedTest } from "@comet-speedtest/core";

const start = document.querySelector<HTMLButtonElement>("#start");
const output = document.querySelector<HTMLPreElement>("#output");

function write(message: string): void {
  if (output) {
    output.textContent = message;
  }
}

start?.addEventListener("click", async () => {
  start.disabled = true;
  write("Loading config...");
  try {
    const config = await loadAndNormalizeConfig({ url: "/comet.config.json" });
    const speedTest = createSpeedTest(config);
    speedTest.on("phase-start", (event) => write(\`Running \${event.phase}...\`));
    const outcome = await speedTest.run();
    write(JSON.stringify(outcome, null, 2));
  } catch (error) {
    write(error instanceof Error ? error.message : String(error));
  } finally {
    start.disabled = false;
  }
});
`,
  );
  await writeJson(resolve(root, "package.json"), {
    name: "__PROJECT_NAME__",
    private: true,
    type: "module",
    scripts: viteScripts(false),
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
  await writeDefaultAssets(root);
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

export async function writeJson(path, value) {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

function viteScripts(includeTest) {
  const checkSteps = [
    "__RUN_SCRIPT__ fmt:check",
    "__RUN_SCRIPT__ lint",
    "__RUN_SCRIPT__ typecheck",
    ...(includeTest ? ["__RUN_SCRIPT__ test"] : []),
    "__RUN_SCRIPT__ build",
  ];
  return {
    dev: "vite --host 0.0.0.0",
    build: "tsc -b && vite build",
    preview: "vite preview --host 0.0.0.0",
    lint: "oxlint src vite.config.ts oxlint.config.ts",
    "lint:fix": "oxlint --fix src vite.config.ts oxlint.config.ts",
    fmt: "oxfmt",
    "fmt:check": "oxfmt --check",
    ...(includeTest ? { test: "vitest run --passWithNoTests" } : {}),
    typecheck: "tsc -b --pretty false",
    check: checkSteps.join(" && "),
  };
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

async function rewriteInternalUiImports(root) {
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

async function removeTests(root) {
  const files = (await collectFiles(root)).filter((file) =>
    /\.test\.(ts|tsx)$/.test(file),
  );
  await Promise.all(files.map((file) => rm(file, { force: true })));
}

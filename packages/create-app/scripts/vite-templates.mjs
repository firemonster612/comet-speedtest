import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { collectFiles } from "../bin/fs-utils.js";

export async function createSourceTemplate(
  root,
  { workspaceRoot, versions, catalogVersion, endpointSetupSection, oxfmtConfig },
) {
  await cp(resolve(workspaceRoot, "apps/production/src"), resolve(root, "src"), {
    recursive: true,
  });
  await removeTests(resolve(root, "src"));
  await cp(
    resolve(workspaceRoot, "apps/production/index.html"),
    resolve(root, "index.html"),
  );
  await writeJson(resolve(root, "package.json"), {
    name: "__PROJECT_NAME__",
    private: true,
    type: "module",
    scripts: viteScripts(),
    dependencies: {
      "@comet-speedtest/core": `^${versions.core}`,
      "@comet-speedtest/widget": `^${versions.widget}`,
      "lucide-react": catalogVersion("lucide-react"),
      react: catalogVersion("react"),
      "react-dom": catalogVersion("react-dom"),
    },
    devDependencies: {
      "@comet-speedtest/mock": `^${versions.mock}`,
      "@types/node": catalogVersion("@types/node"),
      "@types/react": catalogVersion("@types/react"),
      "@types/react-dom": catalogVersion("@types/react-dom"),
      "@vitejs/plugin-react": catalogVersion("@vitejs/plugin-react"),
      oxfmt: catalogVersion("oxfmt"),
      oxlint: catalogVersion("oxlint"),
      typescript: catalogVersion("typescript"),
      vite: catalogVersion("vite"),
    },
    packageManager: "__PACKAGE_MANAGER__",
  });
  await writeCommonFrontendFiles(root, {
    jsx: "react-jsx",
    oxfmtConfig,
    oxlintPlugins: ["typescript", "react"],
    viteConfig: `import { cometMockEndpoints } from "@comet-speedtest/mock";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig(({ mode }) => ({
  plugins: [react(), ...(mode === "mock" ? [cometMockEndpoints()] : [])],
  build: { sourcemap: true },
}));
`,
  });
  await writeFile(
    resolve(root, "README.md"),
    `# COMET_PROJECT_NAME

Source Comet speed test app.

This project owns the app shell around the speed test: page layout, loading and
error states, the theme toggle, and result submission. The speed test itself is
\`SpeedTestWidget\` from \`@comet-speedtest/widget\`, so you get widget fixes by
bumping its version. \`@comet-speedtest/core\` handles measurement and runtime
config.

## Commands

\`\`\`sh
__RUN_SCRIPT__ dev:mock
__RUN_SCRIPT__ dev
__RUN_SCRIPT__ check
__RUN_SCRIPT__ build
__RUN_SCRIPT__ preview
\`\`\`

- \`dev:mock\` starts Vite with isolated local loopback speed test endpoints.
- \`dev\` starts Vite for local development.
- \`check\` validates \`public/comet.config.json\`, then runs formatting, linting,
  typechecking, and a production build.
- \`build\` creates the static production bundle in \`dist\`.
- \`preview\` serves the built app locally.

## Project layout

- \`src/main.tsx\` boots the app.
- \`src/app/ProductionApp.tsx\` is the app shell: it loads the runtime config,
  renders \`SpeedTestWidget\`, and submits results. Anything you render as the
  widget's children appears below its results, inside its theme.
- \`src/app/production.css\` styles the page around the widget. Plain CSS; add
  Tailwind or anything else only if you want it.
- \`public/comet.config.json\` controls branding, endpoint URLs, target
  selection, and result submission at runtime.
- \`scripts/check-config.mjs\` validates it with \`validateConfig\` from
  \`@comet-speedtest/core\`; \`check\` runs it first.
- \`public/logo.svg\` and \`public/favicon.svg\` are the default brand assets.
- \`deploy/nginx\` is present when you chose the NGINX examples during creation.

${endpointSetupSection}
## Customizing

Labels, branding, and colors come from \`public/comet.config.json\`. Layout
around the widget is yours in \`src/app\`. The widget's props, CSS tokens, and
stable \`data-comet\` test hooks are documented in the
[\`@comet-speedtest/widget\` README](https://github.com/firemonster612/comet-speedtest/tree/main/packages/widget#readme).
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
    `import { createSpeedTest, loadAndNormalizeConfig } from "@comet-speedtest/core";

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
    scripts: viteScripts(),
    dependencies: {
      "@comet-speedtest/core": `^${versions.core}`,
    },
    devDependencies: {
      "@comet-speedtest/mock": `^${versions.mock}`,
      "@types/node": catalogVersion("@types/node"),
      oxfmt: catalogVersion("oxfmt"),
      oxlint: catalogVersion("oxlint"),
      typescript: catalogVersion("typescript"),
      vite: catalogVersion("vite"),
    },
    packageManager: "__PACKAGE_MANAGER__",
  });
  await writeCommonFrontendFiles(root, {
    oxfmtConfig,
    oxlintPlugins: ["typescript"],
    viteConfig: `import { cometMockEndpoints } from "@comet-speedtest/mock";
import { defineConfig } from "vite";

export default defineConfig(({ mode }) => ({
  plugins: mode === "mock" ? [cometMockEndpoints()] : [],
  build: { sourcemap: true },
}));
`,
  });
  await writeFile(
    resolve(root, "README.md"),
    `# COMET_PROJECT_NAME

Minimal Comet core-library example. This project is for building your own speed
test UI with \`@comet-speedtest/core\`.

## Commands

\`\`\`sh
__RUN_SCRIPT__ dev:mock
__RUN_SCRIPT__ dev
__RUN_SCRIPT__ check
__RUN_SCRIPT__ build
__RUN_SCRIPT__ preview
\`\`\`

- \`dev:mock\` starts Vite with isolated local loopback speed test endpoints.
- \`dev\` starts Vite for local development.
- \`check\` validates \`public/comet.config.json\`, then runs formatting, linting,
  typechecking, and a production build.
- \`build\` creates the static production bundle in \`dist\`.
- \`preview\` serves the built app locally.

## Project layout

- \`src/main.ts\` is the complete minimal example. It loads runtime config,
  creates a speed test, listens for progress events, and prints the final
  outcome.
- \`public/comet.config.json\` controls endpoint URLs and test settings at runtime.
- \`scripts/check-config.mjs\` validates it with \`validateConfig\` from
  \`@comet-speedtest/core\`; \`check\` runs it first.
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

export async function writeDefaultAssets(root) {
  await mkdir(resolve(root, "public"), { recursive: true });
  const mark = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 32" role="img" aria-label="Comet"><path fill="#5834df" d="M1 22 17 6a9 9 0 1 1 9 15L5 30l12-10-14 6 14-12Z"/></svg>\n`;
  await writeFile(resolve(root, "public/logo.svg"), mark);
  await writeFile(resolve(root, "public/favicon.svg"), mark);
}

export async function writeJson(path, value) {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

function viteScripts() {
  const checkSteps = [
    "node scripts/check-config.mjs",
    "__RUN_SCRIPT__ fmt:check",
    "__RUN_SCRIPT__ lint",
    "__RUN_SCRIPT__ typecheck",
    "__RUN_SCRIPT__ build",
  ];
  return {
    dev: "vite --host 0.0.0.0",
    "dev:mock": "vite --mode mock --host 127.0.0.1",
    build: "tsc -b && vite build",
    preview: "vite preview --host 0.0.0.0",
    lint: "oxlint src vite.config.ts oxlint.config.ts",
    "lint:fix": "oxlint --fix src vite.config.ts oxlint.config.ts",
    fmt: "oxfmt",
    "fmt:check": "oxfmt --check",
    typecheck: "tsc -b --pretty false",
    check: checkSteps.join(" && "),
  };
}

async function writeCommonFrontendFiles(
  root,
  { jsx, oxfmtConfig, oxlintPlugins, viteConfig },
) {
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
  };
  if (jsx) {
    compilerOptions.jsx = jsx;
  }
  await writeJson(resolve(root, "tsconfig.json"), {
    compilerOptions,
    include: ["src", "vite.config.ts", "oxlint.config.ts"],
  });
  await writeFile(resolve(root, "vite.config.ts"), viteConfig);
  await mkdir(resolve(root, "scripts"), { recursive: true });
  await writeFile(
    resolve(root, "scripts/check-config.mjs"),
    `// \`check\` runs this first: it validates public/comet.config.json without
// contacting the endpoints.
import { readFile } from "node:fs/promises";

import { validateConfig } from "@comet-speedtest/core";

const configPath = "public/comet.config.json";
const result = validateConfig(JSON.parse(await readFile(configPath, "utf8")));
if (!result.ok) {
  for (const issue of result.issues) {
    console.error(\`\${issue.path}: \${issue.message}\`);
  }
  console.error(\`\${configPath} is invalid.\`);
  process.exit(1);
}
for (const field of result.unknownFields) {
  console.warn(\`Unknown config field: \${field}\`);
}
console.log(\`\${configPath} is valid.\`);
`,
  );
  await writeFile(
    resolve(root, "oxlint.config.ts"),
    `import { defineConfig } from "oxlint";

export default defineConfig({
  plugins: ${JSON.stringify(oxlintPlugins)},
});
`,
  );
}

async function removeTests(root) {
  const files = (await collectFiles(root)).filter((file) =>
    /\.test\.(ts|tsx)$/.test(file),
  );
  await Promise.all(files.map((file) => rm(file, { force: true })));
}

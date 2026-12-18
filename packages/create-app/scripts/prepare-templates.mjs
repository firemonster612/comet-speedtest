import { spawnSync } from "node:child_process";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  endpointContractUrl,
  nginxExampleUrl,
  sameOriginTargets,
} from "../bin/endpoint-setup.js";
import {
  createCoreTemplate,
  createSourceTemplate,
  writeDefaultAssets,
  writeJson,
} from "./vite-templates.mjs";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const workspaceRoot = resolve(packageRoot, "../..");
const outputRoot = resolve(packageRoot, "dist-templates");
const versions = {
  config: await packageVersion(resolve(workspaceRoot, "packages/config/package.json")),
  core: await packageVersion(resolve(workspaceRoot, "packages/core/package.json")),
  production: await packageVersion(
    resolve(workspaceRoot, "packages/production/package.json"),
  ),
  widget: await packageVersion(resolve(workspaceRoot, "packages/widget/package.json")),
};
const catalog = await workspaceCatalog();
const oxfmtConfig = await generatedOxfmtConfig();
const endpointSetupSection = `## Speed test endpoints

A test measures against the URLs under \`targets\` in
\`public/comet.config.json\`. Each one needs a real server behind it:

- \`download\` serves a large static file.
- \`upload\` accepts a \`POST\` body, drains it completely, and discards it.
- \`latency\` answers a \`HEAD\` or \`GET\` quickly. It is optional and defaults
  to the download URL.

Serve the app and endpoints over **HTTPS with HTTP/2** (recommended) so
streaming uploads run over a single TLS connection. HTTP/1.1 with
\`xhr-chunked\` is supported as a fallback only.

The [endpoint contract](${endpointContractUrl}) has the details, including CORS
for endpoints on another origin.

The \`dev\` and \`preview\` servers only serve the app. They do not provide these
endpoints, so a test cannot produce real results until the endpoints exist.
\`check\` and \`build\` never contact the endpoints, so they pass even when the
endpoints are missing.

If you chose "Configure later" when creating the project (the default), the
\`targets\` URLs are placeholders for same-origin endpoints:

\`\`\`json
${JSON.stringify(sameOriginTargets, null, 2)}
\`\`\`

Next steps:

1. Point \`targets\` at endpoints you already host, or serve the placeholder
   paths from the web server that hosts the app. The optional
   [NGINX example](${nginxExampleUrl}) does this. It is in \`deploy/nginx\` if
   you chose it when creating the project.
2. Run \`__RUN_SCRIPT__ check\`, then \`__RUN_SCRIPT__ build\`, and deploy \`dist\`.
3. Open the deployed app and run a test to confirm the endpoints respond.
`;

await rm(outputRoot, { force: true, recursive: true });
await mkdir(outputRoot, { recursive: true });

await createDeployableTemplate();
await createSourceTemplate(resolve(outputRoot, "source"), {
  workspaceRoot,
  versions,
  catalogVersion,
  endpointSetupSection,
  oxfmtConfig,
});
await createCoreTemplate(resolve(outputRoot, "core"), {
  versions,
  catalogVersion,
  endpointSetupSection,
  oxfmtConfig,
});
await createNginxTemplate();
await writeJson(resolve(outputRoot, "versions.json"), { config: versions.config });
formatTemplates();

console.log(`Generated create-app templates in ${outputRoot}`);

async function createDeployableTemplate() {
  const root = resolve(outputRoot, "deployable");
  await mkdir(resolve(root, "public"), { recursive: true });
  await writeJson(resolve(root, "package.json"), {
    name: "__PROJECT_NAME__",
    private: true,
    type: "module",
    scripts: {
      dev: "comet-speedtest dev",
      "dev:mock": "comet-speedtest dev --mock",
      check: "comet-speedtest check",
      build: "comet-speedtest build",
      preview: "comet-speedtest preview",
    },
    dependencies: {
      "@comet-speedtest/production": `^${versions.production}`,
    },
    packageManager: "__PACKAGE_MANAGER__",
  });
  await writeFile(
    resolve(root, "README.md"),
    `# COMET_PROJECT_NAME

Deployable Comet speed test app.

## Commands

\`\`\`sh
__RUN_SCRIPT__ dev:mock
__RUN_SCRIPT__ dev
__RUN_SCRIPT__ check
__RUN_SCRIPT__ build
__RUN_SCRIPT__ preview
\`\`\`

- \`dev:mock\` serves the bundled Comet app with isolated local loopback speed test endpoints.
- \`dev\` serves the bundled Comet app with your \`public\` files on top.
- \`check\` validates the structure of \`public/comet.config.json\`. It does not contact the endpoints.
- \`build\` copies the app and your \`public\` files into \`dist\`.
- \`preview\` serves the built app locally.

Edit \`public/comet.config.json\` to change branding, endpoints, and result
submission.

${endpointSetupSection}`,
  );
  await writeDefaultAssets(root);
}

async function createNginxTemplate() {
  const root = resolve(outputRoot, "nginx");
  await mkdir(root, { recursive: true });
  const examples = resolve(workspaceRoot, "examples/nginx");
  await cp(resolve(examples, "nginx.conf"), resolve(root, "comet-site.conf"));
  for (const file of [
    "upload-discard.conf",
    "upload-discard-server.mjs",
    "cors.conf",
  ]) {
    await cp(resolve(examples, file), resolve(root, file));
  }
  await writeFile(
    resolve(root, "README.md"),
    `# Comet NGINX Example

Host the app and endpoints on the same origin over **HTTPS with HTTP/2**.
Use HTTP/1.1 with \`xhr-chunked\` only as a fallback.

Create a large download file on the server before running real tests:

\`\`\`sh
mkdir -p /usr/share/nginx/html/speedtest/download
truncate --size 10G /usr/share/nginx/html/speedtest/download/large.bin
\`\`\`

Install the NGINX snippets at the paths referenced by \`comet-site.conf\`:

\`\`\`sh
install -D -m 0644 upload-discard.conf /etc/nginx/snippets/comet-upload-discard.conf
install -D -m 0644 cors.conf /etc/nginx/snippets/comet-cors.conf
\`\`\`

Run \`node upload-discard-server.mjs\` on loopback port \`9080\` (so streaming HTTP/2
uploads drain the full body before replying \`204\`), and adapt \`comet-site.conf\`
for your TLS certificate, server name, and static asset path.
`,
  );
}

async function packageVersion(path) {
  return JSON.parse(await readFile(path, "utf8")).version;
}

async function workspaceCatalog() {
  const text = await readFile(resolve(workspaceRoot, "pnpm-workspace.yaml"), "utf8");
  const entries = new Map([["pnpm", await packageManagerVersion()]]);
  let inCatalog = false;
  for (const line of text.split("\n")) {
    if (line === "catalog:") {
      inCatalog = true;
    } else if (inCatalog) {
      if (line && !line.startsWith("  ")) {
        break;
      }
      const match = /^  (?:"([^"]+)"|([^:]+)): (.+)$/.exec(line);
      if (match) {
        entries.set(match[1] ?? match[2], match[3]);
      }
    }
  }
  return entries;
}

async function packageManagerVersion() {
  const rootPackage = JSON.parse(
    await readFile(resolve(workspaceRoot, "package.json"), "utf8"),
  );
  const match = /^pnpm@(.+)$/.exec(rootPackage.packageManager ?? "");
  if (!match) {
    throw new Error("Root package.json must declare packageManager as pnpm@<version>.");
  }
  return match[1];
}

function catalogVersion(name) {
  const version = catalog.get(name);
  if (!version) {
    throw new Error(`Missing ${name} in pnpm-workspace.yaml catalog.`);
  }
  return version;
}

async function generatedOxfmtConfig() {
  const config = JSON.parse(
    await readFile(resolve(workspaceRoot, ".oxfmtrc.json"), "utf8"),
  );
  config.ignorePatterns = [
    ...new Set([...(config.ignorePatterns ?? []), "pnpm-workspace.yaml"]),
  ];
  return `${JSON.stringify(config, null, 2)}\n`;
}

function formatTemplates() {
  const result = spawnSync("pnpm", ["exec", "oxfmt", outputRoot], {
    stdio: "inherit",
  });
  if (result.status !== 0) {
    throw new Error("Failed to format generated templates.");
  }
}

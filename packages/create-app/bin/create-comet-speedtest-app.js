#!/usr/bin/env node
import { cancel, confirm, isCancel, select, text } from "@clack/prompts";

import { printNextSteps, scaffoldProject } from "./project-scaffold.js";

const supportedPackageManagers = ["pnpm", "npm", "yarn", "bun"];
const defaultBrandName = "Comet Speed Test";
const noSubmission = Object.freeze({ submitUrl: null, includeRawSamples: false });
const helpText = `Usage: create-comet-speedtest-app [project-name] [options]

Creates a Comet speed test project in ./<project-name>. In an interactive
terminal it prompts for anything a flag does not set. Otherwise it uses the
defaults below, and project-name is required.

Modes (default: --deploy):
  --deploy, --deployable   Deployable configured app with no source code
  --source                 Source app: editable app shell, UI from @comet-speedtest/widget
  --core                   Minimal custom app using the core library

Options:
  --pm, --package-manager <name>
                           ${supportedPackageManagers.join(", ")}. Default: the package manager
                           running this command, otherwise pnpm
  --nginx                  Use same-origin NGINX endpoints and copy the NGINX
                           example into deploy/nginx
  --no-nginx               Do not copy the NGINX example
  --install, --no-install  Install dependencies. Default: --install
  --git, --no-git          Initialize a git repository. Default: --git
  -y, --yes                Accept defaults for any prompt not set by a flag
  -h, --help               Show this help

Non-interactive runs also use the brand name "${defaultBrandName}", no result
submission, and, without --nginx, placeholder endpoint URLs in
public/comet.config.json that you replace with your own endpoints.

Example:
  create-comet-speedtest-app my-speedtest --deploy --nginx --pm pnpm --no-git`;

class PromptCancelledError extends Error {
  constructor() {
    super("Prompt cancelled.");
    this.name = "PromptCancelledError";
  }
}

main().catch((error) => {
  if (error instanceof PromptCancelledError) {
    process.exitCode = 1;
    return;
  }
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});

async function main() {
  const args = process.argv.slice(2);
  // Help wins over any other flag, including ones that would fail to parse.
  if (args.includes("--help") || args.includes("-h")) {
    console.log(helpText);
    return;
  }
  const cli = parseArgs(args);
  const prompt = createPrompt(cli.yes);
  const projectName = cli.target ?? (await promptText(prompt, "Project name"));
  if (!projectName) {
    throw new Error("Project name is required.");
  }
  const mode = cli.mode ?? (await promptMode(prompt));
  const packageManager =
    cli.packageManager ??
    (await promptPackageManager(prompt, detectPackageManager() ?? "pnpm"));
  const brandName =
    mode === "core"
      ? defaultBrandName
      : await promptText(prompt, "Brand name", defaultBrandName);
  const endpoints = await promptEndpoints(prompt, cli.endpointKind);
  const result = mode === "core" ? noSubmission : await promptResultSubmission(prompt);
  const includeNginx =
    endpoints.kind === "nginx" &&
    (cli.nginx ?? (await promptYesNo(prompt, "Include NGINX example files?", true)));
  const install =
    cli.install ?? (await promptYesNo(prompt, "Install dependencies now?", true));
  const git =
    cli.git ?? (await promptYesNo(prompt, "Initialize git repository?", true));

  await scaffoldProject({
    projectName,
    mode,
    packageManager,
    brandName,
    endpoints,
    result,
    includeNginx,
    install,
    git,
  });

  printNextSteps({
    projectName,
    installed: install,
    packageManager,
    endpoints,
    includeNginx,
  });
}

function parseArgs(args) {
  const cli = {
    git: undefined,
    install: undefined,
    mode: undefined,
    nginx: undefined,
    packageManager: undefined,
    target: undefined,
    endpointKind: undefined,
    yes: false,
  };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--") {
      // Package-manager `create` commands may forward the separator itself.
      continue;
    } else if (arg === "--source") {
      cli.mode = "source";
    } else if (arg === "--deploy" || arg === "--deployable") {
      cli.mode = "deployable";
    } else if (arg === "--core") {
      cli.mode = "core";
    } else if (arg === "--install") {
      cli.install = true;
    } else if (arg === "--no-install") {
      cli.install = false;
    } else if (arg === "--git") {
      cli.git = true;
    } else if (arg === "--no-git") {
      cli.git = false;
    } else if (arg === "--nginx") {
      cli.nginx = true;
      cli.endpointKind = "nginx";
    } else if (arg === "--no-nginx") {
      cli.nginx = false;
    } else if (arg === "-y" || arg === "--yes") {
      cli.yes = true;
    } else if (arg === "--package-manager" || arg === "--pm") {
      cli.packageManager = requireValue(args, index, arg);
      validatePackageManager(cli.packageManager);
      index += 1;
    } else if (!arg.startsWith("-") && !cli.target) {
      cli.target = arg;
    } else {
      throw new Error(
        `Unknown argument "${arg}". Run create-comet-speedtest-app --help for usage.`,
      );
    }
  }
  return cli;
}

function requireValue(args, index, flag) {
  const value = args[index + 1];
  if (!value || value.startsWith("--")) {
    throw new Error(`${flag} requires a value.`);
  }
  return value;
}

function validatePackageManager(packageManager) {
  if (!supportedPackageManagers.includes(packageManager)) {
    throw new Error(
      `Unsupported package manager "${packageManager}". Choose one of: ${supportedPackageManagers.join(", ")}.`,
    );
  }
}

function detectPackageManager() {
  const userAgent = process.env.npm_config_user_agent ?? "";
  const match = /^(pnpm|npm|yarn|bun)\//.exec(userAgent);
  return match?.[1] ?? null;
}

function createPrompt(yes) {
  return {
    isInteractive: !yes && Boolean(process.stdin.isTTY && process.stdout.isTTY),
    input: process.stdin,
    output: process.stdout,
  };
}

async function promptMode(prompt) {
  return promptSelect(prompt, "What do you want to create?", "deployable", [
    { value: "deployable", label: "Deployable configured app" },
    { value: "source", label: "Source app with an editable app shell" },
    { value: "core", label: "Minimal custom app using the core library" },
  ]);
}

async function promptPackageManager(prompt, defaultValue) {
  return promptSelect(
    prompt,
    "Which package manager should the project use?",
    defaultValue,
    [
      { value: "pnpm", label: "pnpm" },
      { value: "npm", label: "npm" },
      { value: "yarn", label: "Yarn" },
      { value: "bun", label: "Bun" },
    ],
  );
}

async function promptEndpoints(prompt, endpointKind) {
  if (endpointKind === "nginx") {
    return { kind: "nginx" };
  }
  const kind = await promptSelect(
    prompt,
    "How will speed test endpoints be hosted?",
    "later",
    [
      { value: "later", label: "Configure later (writes placeholder URLs)" },
      { value: "nginx", label: "Same-origin NGINX" },
      { value: "external", label: "Existing external endpoint URLs" },
    ],
  );
  if (kind === "nginx") {
    return { kind: "nginx" };
  }
  if (kind === "external") {
    return {
      kind: "external",
      download: await promptText(prompt, "Download endpoint URL"),
      upload: await promptText(prompt, "Upload endpoint URL"),
      latency: await promptText(prompt, "Latency endpoint URL", ""),
    };
  }
  return { kind: "later" };
}

async function promptResultSubmission(prompt) {
  const enabled = await promptYesNo(prompt, "Submit completed result records?", false);
  if (!enabled) {
    return noSubmission;
  }
  return {
    submitUrl: await promptText(prompt, "Result submission URL"),
    includeRawSamples: await promptYesNo(
      prompt,
      "Include raw throughput and latency samples?",
      false,
    ),
  };
}

async function promptText(prompt, label, defaultValue = "") {
  if (!prompt.isInteractive) {
    return defaultValue;
  }
  const answer = await text({
    message: label,
    defaultValue,
    placeholder: defaultValue || undefined,
    input: prompt.input,
    output: prompt.output,
  });
  const value = handlePromptValue(answer).trim();
  return value || defaultValue;
}

async function promptYesNo(prompt, label, defaultValue) {
  if (!prompt.isInteractive) {
    return defaultValue;
  }
  const answer = await confirm({
    message: label,
    initialValue: defaultValue,
    input: prompt.input,
    output: prompt.output,
  });
  return handlePromptValue(answer);
}

async function promptSelect(prompt, label, defaultValue, options) {
  if (!prompt.isInteractive) {
    return defaultValue;
  }
  const answer = await select({
    message: label,
    options,
    initialValue: defaultValue,
    input: prompt.input,
    output: prompt.output,
  });
  return handlePromptValue(answer);
}

function handlePromptValue(value) {
  if (isCancel(value)) {
    cancel("Operation cancelled.");
    throw new PromptCancelledError();
  }
  return value;
}

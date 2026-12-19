import { readFileSync, writeFileSync } from "node:fs";

// Finishes the Tailwind build of dist/styles.css and guards its scope:
//
// 1. Drops Tailwind's `@layer properties` fallback. It sets `--tw-*` defaults on
//    `*` for browsers without `@property`, all of which also lack `@scope`.
// 2. Fails unless every top-level rule is `@scope (.comet) to (.ls-slot > *)`
//    (the widget minus host content in its slot) or one that can't select
//    elements (`@font-face`, `@keyframes`, `@property`), and no scoped rule
//    targets the document (`:root`, `html`, `body`, `:host`).

const [path] = process.argv.slice(2);
if (!path) {
  console.error("Usage: node scripts/finish-css.mjs <styles.css>");
  process.exit(1);
}

const GLOBAL_AT_RULES = /^@(?:font-face|keyframes|property)\b/;
const SCOPE = /^@scope\s*\(\.comet\)\s*to\s*\(\.ls-slot\s*>\s*\*\)\s*$/;
const DOCUMENT_SELECTOR = /(?:^|[\s,>+~(])(?:html|body|:root|:host)(?![\w-])/;

const css = readFileSync(path, "utf8");
const kept = [];
const violations = [];

for (const block of topLevelBlocks(css)) {
  const prelude = block.prelude.trim();
  if (/^@layer\s+properties\b/.test(prelude)) {
    continue;
  }
  if (GLOBAL_AT_RULES.test(prelude)) {
    kept.push(block.text);
    continue;
  }
  if (!SCOPE.test(prelude)) {
    violations.push(
      `top-level rule outside @scope (.comet) to (.ls-slot > *): ${prelude || block.text}`,
    );
    continue;
  }
  for (const selector of preludes(block.body)) {
    if (DOCUMENT_SELECTOR.test(selector)) {
      violations.push(`scoped rule targets the document: ${selector}`);
    }
  }
  kept.push(block.text);
}

if (violations.length > 0) {
  console.error(`${path} styles outside the widget:`);
  for (const violation of violations) {
    console.error(`  - ${violation}`);
  }
  process.exit(1);
}

writeFileSync(path, `${kept.join("\n")}\n`);

/** Top-level statements and blocks, skipping comments and strings. */
function topLevelBlocks(text) {
  const blocks = [];
  let start = 0;
  let depth = 0;
  let open = -1;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      if (depth === 0 && start === i) {
        start = end + 2;
      }
      i = end + 1;
    } else if (char === '"' || char === "'") {
      i = text.indexOf(char, i + 1);
    } else if (char === "{") {
      if (depth === 0) {
        open = i;
      }
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        blocks.push({
          isBlock: true,
          prelude: text.slice(start, open),
          body: text.slice(open + 1, i),
          text: text.slice(start, i + 1).trim(),
        });
        start = i + 1;
      }
    } else if (char === ";" && depth === 0) {
      blocks.push({
        isBlock: false,
        prelude: text.slice(start, i),
        body: "",
        text: text.slice(start, i + 1).trim(),
      });
      start = i + 1;
    }
  }
  return blocks.filter((block) => block.text !== "");
}

/** Every rule prelude (selector or at-rule condition) inside a block, at any depth. */
function preludes(body) {
  return topLevelBlocks(body)
    .filter((block) => block.isBlock)
    .flatMap((block) => [block.prelude.trim(), ...preludes(block.body)]);
}

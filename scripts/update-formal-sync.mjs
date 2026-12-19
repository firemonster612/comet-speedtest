// Re-hash the covered files of formal checks into their sync.json, after the
// check has been reviewed against the change and `pnpm formal` passes.
//
//   node scripts/update-formal-sync.mjs [check ...]   (default: every check)
import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { formalChecks, hashFileSha256 } from "./formal-sync-config.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const names = process.argv.slice(2);

for (const check of formalChecks(root)) {
  if (names.length > 0 && !names.includes(check.name)) {
    continue;
  }
  const coveredFiles = Object.fromEntries(
    check.config.covers.map((rel) => [rel, hashFileSha256(resolve(root, rel))]),
  );
  writeFileSync(
    resolve(root, check.syncPath),
    `${JSON.stringify({ coveredFiles }, null, 2)}\n`,
  );
  console.log(
    `Synced ${check.syncPath} (${check.config.covers.length} covered files, sha256).`,
  );
}

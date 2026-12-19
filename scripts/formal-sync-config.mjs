import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Formal checks: each formal/<name>/ with a check.json. `covers` lists the
 * source files the check models; sync.json beside it records their SHA-256
 * hashes, so the guardrails fail when one changes until the check is reviewed.
 */
export function formalChecks(root) {
  const formal = join(root, "formal");
  return readdirSync(formal, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() && existsSync(join(formal, entry.name, "check.json")),
    )
    .map((entry) => {
      const dir = join(formal, entry.name);
      return {
        name: entry.name,
        dir,
        syncPath: `formal/${entry.name}/sync.json`,
        config: JSON.parse(readFileSync(join(dir, "check.json"), "utf8")),
      };
    });
}

/** Compute a line-ending-normalized SHA-256 content hash so CRLF checkouts match LF. */
export function hashFileSha256(filePath) {
  const normalized = readFileSync(filePath, "utf8").replaceAll("\r\n", "\n");
  return createHash("sha256").update(normalized, "utf8").digest("hex");
}

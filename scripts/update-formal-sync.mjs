import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  COVERED_PATHS,
  FORMAL_SYNC_PATH,
  FORMAL_TEST_PATH,
  hashFileSha256,
} from "./formal-sync-config.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const payload = {
  formalTest: FORMAL_TEST_PATH,
  coveredFiles: Object.fromEntries(
    COVERED_PATHS.map((rel) => [rel, hashFileSha256(resolve(root, rel))]),
  ),
};

writeFileSync(resolve(root, FORMAL_SYNC_PATH), `${JSON.stringify(payload, null, 2)}\n`);
console.log(
  `Synced ${FORMAL_SYNC_PATH} (${COVERED_PATHS.length} covered files, sha256).`,
);

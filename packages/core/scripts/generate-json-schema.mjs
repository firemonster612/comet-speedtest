import { writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { buildRuntimeConfigJsonSchema } from "../dist/config/jsonSchema.js";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outPath = resolve(packageRoot, "dist/comet.config.schema.json");
const schema = buildRuntimeConfigJsonSchema();

await writeFile(outPath, `${JSON.stringify(schema, null, 2)}\n`, "utf8");

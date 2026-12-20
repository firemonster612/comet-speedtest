import { readFileSync } from "node:fs";
import { join } from "node:path";

import { parseConfig } from "tla";

/** Read both model bounds and require a mutant for each behavioral guarantee. */
export function loadModel({ name, dir, config }) {
  const spec = readFileSync(join(dir, `${config.spec}.tla`), "utf8");
  const cfg = readFileSync(join(dir, `${config.spec}.cfg`), "utf8");
  const fullCfg = readFileSync(join(dir, `${config.spec}Full.cfg`), "utf8");
  const models = [parseConfig(cfg), parseConfig(fullCfg)];
  const properties = new Set(models.flatMap((model) => model.properties));
  const declared = new Set([
    ...models.flatMap((model) => model.invariants),
    ...properties,
  ]);
  const targets = new Set(config.mutants.map(({ property }) => property));
  const missing = [...declared].filter(
    (property) =>
      property !== "TypeOK" &&
      !property.startsWith("W_") &&
      !property.startsWith("Lemma_") &&
      !targets.has(property),
  );
  if (missing.length) {
    throw new Error(
      `formal/${name}/check.json: add spec mutants for ${missing.join(", ")}.`,
    );
  }
  return {
    ...config,
    fullCfg,
    properties,
    name,
    dir,
    source: spec,
    cfg,
    // The model's CONSTANTS block, reused for mutant and witness configs.
    constants: cfg.slice(0, cfg.indexOf("SPECIFICATION")),
    witnesses: [...spec.matchAll(/^(W_\w+) ==/gm)].map((match) => match[1]),
  };
}

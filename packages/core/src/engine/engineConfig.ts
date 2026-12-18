import {
  normalizeConfig,
  type NormalizedSpeedTestConfig,
} from "@comet-speedtest/config";

import type { SpeedTestConfig } from "../results/resultTypes";

/** True for a config `normalizeConfig` already produced (it carries a hash). */
export function isNormalizedConfig(
  config: SpeedTestConfig,
): config is NormalizedSpeedTestConfig {
  const { diagnostics } = config as { diagnostics?: unknown };
  return (
    typeof diagnostics === "object" &&
    diagnostics !== null &&
    "configHash" in diagnostics
  );
}

export function resolveEngineConfig(
  config: SpeedTestConfig,
  baseUrl?: string,
): NormalizedSpeedTestConfig {
  if (isNormalizedConfig(config)) {
    return config;
  }
  return normalizeConfig(config, {
    baseUrl:
      baseUrl ??
      (typeof location === "undefined" ? "http://localhost/" : location.href),
  });
}

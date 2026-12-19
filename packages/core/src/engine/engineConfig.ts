import {
  isNormalizedConfig,
  normalizeConfig,
  type NormalizedSpeedTestConfig,
} from "@comet-speedtest/config";

import type { SpeedTestConfig } from "../results/resultTypes";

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

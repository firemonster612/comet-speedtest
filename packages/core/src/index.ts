import { SpeedTestEngine } from "./engine/SpeedTestEngine";
import type {
  CapabilityReport,
  SpeedTestConfig,
  SpeedTestEngine as SpeedTest,
} from "./results/resultTypes";

export interface SpeedTestOptions {
  baseUrl?: string;
  capabilities?: CapabilityReport;
}

export function createSpeedTest(
  config: SpeedTestConfig,
  options?: SpeedTestOptions,
): SpeedTest {
  return new SpeedTestEngine(config, options);
}

export type * from "./results/resultTypes";
export { RunActiveError } from "./engine/lifecycle";
export { RuntimeConfigError } from "@comet-speedtest/config";
export type {
  NormalizedSpeedTestConfig,
  RuntimeConfig,
  RuntimeTargetProfile,
  RuntimeTargets,
  RuntimeTargetSelectionConfig,
} from "@comet-speedtest/config";
export { gradeBufferbloat } from "./results/bufferbloat";
export { compareAgainstPlan } from "./plans/compareAgainstPlan";
export type * from "./plans/planTypes";
export { scoreConnectionQuality } from "./quality/scoreConnectionQuality";
export type * from "./quality/qualityTypes";
export { createResultRecord } from "./records/createResultRecord";
export type * from "./records/resultRecordTypes";
export {
  selectConfiguredTarget,
  selectTarget,
  TargetSelectionError,
} from "./targets/selectTarget";
export type * from "./targets/targetTypes";

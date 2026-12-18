import { normalizeConfig, validateConfig } from "@comet-speedtest/config";
import {
  createResultRecord,
  createSpeedTest,
  gradeBufferbloat,
  selectTarget,
  type SpeedTestResult,
} from "@comet-speedtest/core";
import { detectCapabilities } from "@comet-speedtest/core/diagnostics";
import { type UseSpeedTestResult, useSpeedTest } from "@comet-speedtest/core/react";
import {
  createTestSpeedTest,
  SyntheticMeasurementAdapter,
} from "@comet-speedtest/core/testing";

const config = normalizeConfig({
  targets: {
    download: "/speedtest/download/large.bin",
    upload: "/speedtest/upload",
  },
});

const validation = validateConfig(config);
if (!validation.ok) {
  throw new Error("config should validate");
}

const engine = createSpeedTest(config);
const unsubscribe = engine.subscribe((state, event) => {
  void state.status;
  void event.type;
});
unsubscribe();
const controller = new AbortController();
const runWithSignal = () => engine.run({ signal: controller.signal });
void runWithSignal;
const testEngine = createTestSpeedTest(config, {
  measurementAdapter: new SyntheticMeasurementAdapter(),
});

void engine.getState();
void testEngine.getConfig();
void detectCapabilities();
void gradeBufferbloat({
  idle: null,
  underDownloadLoad: null,
  underUploadLoad: null,
});
void selectTarget({
  targets: [
    {
      id: "local",
      targets: config.targets,
    },
  ],
  strategy: "forced",
  targetId: "local",
});

const useHook: (input: typeof config) => UseSpeedTestResult = useSpeedTest;
void useHook;

declare const result: SpeedTestResult;
void createResultRecord(result);

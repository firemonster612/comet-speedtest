import { normalizeConfig } from "@comet-speedtest/config";
import type { SpeedTestResult } from "@comet-speedtest/core";
import {
  type ColorScheme,
  SpeedTestWidget,
  type SpeedTestWidgetProps,
  ThemeToggle,
  type ThemeToggleProps,
} from "@comet-speedtest/widget";

import "@comet-speedtest/widget/styles.css";
import { useState } from "react";

// A host that normalizes its config against another origin, owns the color
// scheme, correlates runs by the engine's run id, and fills the slot.
const config = normalizeConfig(
  { targets: { download: "/speedtest/download.bin", upload: "/speedtest/upload" } },
  { baseUrl: "https://speed.example.com/" },
);

export function Host({ onSaved }: { onSaved: (runId: string) => void }) {
  const [scheme, setScheme] = useState<ColorScheme>("system");
  const toggle: ThemeToggleProps = { value: scheme, onChange: setScheme };
  const onStart: SpeedTestWidgetProps["onStart"] = ({ runId }) => onSaved(runId);
  return (
    <>
      <ThemeToggle {...toggle} />
      <SpeedTestWidget
        brand={{ name: "Example", logoDarkUrl: "/logo-dark.svg", homeUrl: "/" }}
        colorScheme={scheme}
        config={config}
        content={{ title: "Speed test" }}
        onResult={(result: SpeedTestResult) => onSaved(result.runId)}
        onStart={onStart}
        theme={config.theme}
      >
        <p>Diagnostics</p>
      </SpeedTestWidget>
    </>
  );
}

import type { ColorScheme, normalizeConfig } from "@comet-speedtest/config";
import { SpeedTestWidget } from "@comet-speedtest/widget";
import { ErrorNotice } from "@comet-speedtest/widget/src/components/ErrorNotice";
import {
  Alert,
  AlertAction,
  AlertDescription,
} from "@comet-speedtest/widget/src/components/ui/alert";
import { Button } from "@comet-speedtest/widget/src/components/ui/button";
import { Monitor, Moon, Sun, X } from "lucide-react";
import { useState } from "react";

import type { PreviewScheme } from "../panels/ThemePanel";

const PREVIEW_ORDER: PreviewScheme[] = ["config", "light", "dark"];
const PREVIEW_META: Record<PreviewScheme, { label: string; icon: typeof Monitor }> = {
  config: { label: "Config", icon: Monitor },
  light: { label: "Light", icon: Sun },
  dark: { label: "Dark", icon: Moon },
};

export function PreviewThemeToggle({
  value,
  onChange,
}: {
  value: PreviewScheme;
  onChange: (scheme: PreviewScheme) => void;
}) {
  const next =
    PREVIEW_ORDER[(PREVIEW_ORDER.indexOf(value) + 1) % PREVIEW_ORDER.length] ??
    "config";
  const current = PREVIEW_META[value];
  const nextMeta = PREVIEW_META[next];
  const Icon = current.icon;
  return (
    <Button
      aria-label={`Preview theme: ${current.label}. Switch to ${nextMeta.label}.`}
      className="h-10 gap-2 rounded-full px-3 text-muted-foreground"
      onClick={() => onChange(next)}
      title={`Preview theme: ${current.label}`}
      variant="ghost"
    >
      <Icon aria-hidden="true" className="size-[18px]" />
      <span>{current.label}</span>
    </Button>
  );
}

export function DismissibleErrorNotice({ error }: { error: Error }) {
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) {
    return null;
  }
  return <ErrorNotice error={error} onDismiss={() => setDismissed(true)} />;
}

export function DismissibleValidationAlert({
  className,
  message,
}: {
  className?: string;
  message: string;
}) {
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) {
    return null;
  }
  return (
    <div className={className}>
      <Alert variant="destructive">
        <AlertDescription className="[overflow-wrap:anywhere]">
          {message}
        </AlertDescription>
        <AlertAction>
          <Button
            aria-label="Dismiss validation error"
            onClick={() => setDismissed(true)}
            size="icon-xs"
            type="button"
            variant="ghost"
          >
            <X aria-hidden="true" />
          </Button>
        </AlertAction>
      </Alert>
    </div>
  );
}

/** The live preview pane: the speed-test widget, or a validation notice. */
export function PlaygroundPreview({
  normalized,
  colorScheme,
  invalidKey,
}: {
  normalized: ReturnType<typeof normalizeConfig> | null;
  colorScheme: ColorScheme;
  invalidKey: string | null;
}) {
  if (!normalized) {
    return (
      <DismissibleValidationAlert
        className="mx-auto w-full max-w-xl px-5"
        key={invalidKey ?? "invalid"}
        message="Fix config validation before running."
      />
    );
  }
  return (
    <SpeedTestWidget
      brand={normalized.brand}
      colorScheme={colorScheme}
      config={normalized}
      content={normalized.content}
      theme={normalized.theme}
    />
  );
}

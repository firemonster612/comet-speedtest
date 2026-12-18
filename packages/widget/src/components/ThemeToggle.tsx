import type { ColorScheme } from "@comet-speedtest/config";
import { Monitor, Moon, Sun } from "lucide-react";

import { useEffectiveColorScheme } from "../hooks/useTheme";
import { Button } from "./ui/button";

const ORDER: ColorScheme[] = ["system", "light", "dark"];
const ICON = { system: Monitor, light: Sun, dark: Moon } as const;

export interface ThemeToggleProps {
  /** The current preference. Controlled: pass the same value to `SpeedTestWidget`. */
  value: ColorScheme;
  onChange: (scheme: ColorScheme) => void;
}

/**
 * Cycles system → light → dark. Works anywhere on the page: it carries its own
 * Comet scope and draws with Comet's default palette for the chosen scheme.
 */
export function ThemeToggle({ value, onChange }: ThemeToggleProps) {
  const next = ORDER[(ORDER.indexOf(value) + 1) % ORDER.length] ?? "system";
  const Icon = ICON[value];
  return (
    <span
      className="comet"
      data-color-scheme={value}
      data-effective-color-scheme={useEffectiveColorScheme(value)}
    >
      <Button
        aria-label={`Theme: ${value}. Switch to ${next} mode.`}
        onClick={() => onChange(next)}
        className="h-10 gap-2 rounded-full px-3 text-muted-foreground"
        title={`Theme: ${value}`}
        variant="ghost"
      >
        <Icon aria-hidden="true" className="size-[18px]" />
        <span className="capitalize">{value}</span>
      </Button>
    </span>
  );
}

import type { ColorScheme } from "@comet-speedtest/config";
import { useState } from "react";

const STORAGE_KEY = "comet:color-scheme";

/**
 * The visitor's color-scheme choice. Defaults to `fallback` (the config's
 * colorScheme) until they pick one, then remembers it in localStorage.
 * "system" means follow the OS.
 */
export function useColorScheme(
  fallback: ColorScheme,
): readonly [ColorScheme, (scheme: ColorScheme) => void] {
  const [override, setOverride] = useState<ColorScheme | null>(readScheme);
  const setScheme = (next: ColorScheme): void => {
    setOverride(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // storage unavailable — keep the in-memory choice only
    }
  };
  return [override ?? fallback, setScheme] as const;
}

function readScheme(): ColorScheme | null {
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    return value === "light" || value === "dark" || value === "system" ? value : null;
  } catch {
    return null;
  }
}

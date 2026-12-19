import type { ColorScheme, RuntimeTheme } from "@comet-speedtest/config";
import { type RefCallback, useCallback, useSyncExternalStore } from "react";

import { applyTheme } from "../theme/applyTheme";

const DARK_QUERY = "(prefers-color-scheme: dark)";

function subscribeSystemScheme(onChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }
  const media = window.matchMedia(DARK_QUERY);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

type EffectiveScheme = "light" | "dark";

function systemScheme(): EffectiveScheme {
  return typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia(DARK_QUERY).matches
    ? "dark"
    : "light";
}

/** The light/dark scheme `scheme` resolves to, following the OS live for "system". */
export function useEffectiveColorScheme(scheme: ColorScheme): EffectiveScheme {
  const system = useSyncExternalStore<EffectiveScheme>(
    subscribeSystemScheme,
    systemScheme,
    () => "light",
  );
  return scheme === "system" ? system : scheme;
}

/**
 * A ref callback that themes the widget root: {@link applyTheme} writes the
 * runtime tokens and the `data-color-scheme`/`data-effective-color-scheme`
 * attributes onto it. Runs again when the theme's content, the scheme, or (for
 * "system") the OS scheme changes, not on every render of a new theme object.
 * Nothing outside the root is touched.
 */
export function useThemeRoot(
  theme: RuntimeTheme | undefined,
  colorScheme: ColorScheme,
): RefCallback<HTMLElement> {
  const effective = useEffectiveColorScheme(colorScheme);
  const themeJson = JSON.stringify(theme ?? {});
  return useCallback(
    (root: HTMLElement | null) => {
      if (root) {
        applyTheme(
          { ...(JSON.parse(themeJson) as RuntimeTheme), colorScheme },
          root,
          effective,
        );
      }
    },
    [themeJson, colorScheme, effective],
  );
}

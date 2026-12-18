import type { RuntimeTheme } from "@comet-speedtest/config";
import type { ReactNode } from "react";

import { useApplyTheme } from "../hooks/useTheme";

/**
 * Applies a runtime theme to the document root (`<html>`) for everything
 * rendered beneath it. This is the recommended way to theme a Comet app.
 */
export function CometThemeProvider({
  theme,
  children,
}: {
  theme?: RuntimeTheme | undefined;
  children: ReactNode;
}) {
  useApplyTheme(theme);
  return children;
}

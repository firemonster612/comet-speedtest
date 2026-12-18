import type { RuntimeTheme, RuntimeThemePalette } from "@comet-speedtest/config";

import { defaultThemeTokens } from "./tokens";

type Rgb = [number, number, number];
type Rgba = [number, number, number, number];

const WHITE: Rgb = [255, 255, 255];
const DARK_INK = "#0b1014";
const DARK_INK_RGB: Rgb = [11, 16, 20];

/**
 * Apply a runtime theme by writing semantic tokens (--primary, --background,
 * --foreground, ...) onto `root` and toggling `.dark`. Composites translucent
 * surfaces and brand fills against the real backdrop and ensures WCAG AA ink.
 */
export function applyTheme(theme: RuntimeTheme | undefined, root: HTMLElement): void {
  const requestedScheme = theme?.colorScheme ?? defaultThemeTokens.colorScheme;
  const effectiveScheme =
    requestedScheme === "system"
      ? prefersDark(root.ownerDocument.defaultView)
        ? "dark"
        : "light"
      : requestedScheme;
  const tokens = resolveThemeTokens(theme, effectiveScheme, requestedScheme);
  const doc = root.ownerDocument;
  const { primaryColor, accentColor, backgroundColor, surfaceColor, textColor } =
    tokens.palette;

  const pageBgRgb = resolveOpaqueRgb(backgroundColor, WHITE, doc);
  const surfaceRgb = resolveOpaqueRgb(surfaceColor, pageBgRgb, doc);

  const fallbackOnFill = effectiveScheme === "dark" ? DARK_INK : "#ffffff";
  const primaryFg = contrastForegroundRgb(
    primaryColor,
    fallbackOnFill,
    surfaceRgb,
    doc,
  );
  const accentFg = contrastForegroundRgb(accentColor, fallbackOnFill, surfaceRgb, doc);

  const safeForeground = ensureContrastInk(textColor, pageBgRgb, doc);
  const safeCardForeground = ensureContrastInk(textColor, surfaceRgb, doc);
  const safeMutedForeground = ensureContrastInk(
    tokens.palette.mutedTextColor,
    pageBgRgb,
    doc,
  );
  const safeCardMutedForeground = ensureContrastInk(
    tokens.palette.mutedTextColor,
    surfaceRgb,
    doc,
  );
  const downloadInk = pickBrandInk(primaryColor, safeForeground, pageBgRgb, doc);
  const uploadInk = pickBrandInk(accentColor, safeForeground, pageBgRgb, doc);

  const mutedMix =
    effectiveScheme === "dark"
      ? `color-mix(in oklab, ${surfaceColor} 91%, ${safeCardForeground})`
      : `color-mix(in oklab, ${surfaceColor} 94%, ${safeCardForeground})`;
  const secondaryMix =
    effectiveScheme === "dark"
      ? `color-mix(in oklab, ${surfaceColor} 85%, ${safeCardForeground})`
      : `color-mix(in oklab, ${surfaceColor} 89%, ${safeCardForeground})`;

  root.style.setProperty("--download-ink", downloadInk);
  root.style.setProperty("--upload-ink", uploadInk);
  root.style.setProperty("--primary", primaryColor);
  root.style.setProperty("--primary-foreground", primaryFg);
  root.style.setProperty("--ring", downloadInk);
  root.style.setProperty("--accent", accentColor);
  root.style.setProperty("--accent-foreground", accentFg);
  root.style.setProperty("--background", backgroundColor);
  root.style.setProperty("--card", surfaceColor);
  root.style.setProperty("--card-foreground", safeCardForeground);
  root.style.setProperty("--popover", surfaceColor);
  root.style.setProperty("--popover-foreground", safeCardForeground);
  root.style.setProperty("--secondary", secondaryMix);
  root.style.setProperty("--secondary-foreground", safeCardForeground);
  root.style.setProperty("--muted", mutedMix);
  root.style.setProperty("--muted-foreground", safeMutedForeground);
  root.style.setProperty("--card-muted-foreground", safeCardMutedForeground);
  root.style.setProperty("--foreground", safeForeground);
  root.style.setProperty("--border", tokens.palette.borderColor);
  root.style.setProperty("--font", tokens.fontFamily);
  root.style.setProperty("--radius", tokens.radius);

  root.style.colorScheme =
    tokens.colorScheme === "system" ? "light dark" : tokens.colorScheme;
  root.dataset.colorScheme = tokens.colorScheme;
  root.dataset.effectiveColorScheme = effectiveScheme;
  root.classList.toggle("dark", effectiveScheme === "dark");
}

/** Compute WCAG 2.x contrast ratio between two sRGB triples. */
function contrastRatio(a: Rgb, b: Rgb): number {
  const lumA = relativeLuminance(a[0], a[1], a[2]);
  const lumB = relativeLuminance(b[0], b[1], b[2]);
  return (Math.max(lumA, lumB) + 0.05) / (Math.min(lumA, lumB) + 0.05);
}

function contrastForegroundRgb(
  color: string,
  fallback: string,
  backdrop: Rgb,
  doc?: Document | null,
): string {
  const rgba = resolveCssColorRgba(color, doc);
  if (!rgba) {
    return fallback;
  }
  return bestInkForRgb(composite(rgba, backdrop));
}

function bestInkForRgb(fill: Rgb): string {
  if (contrastRatio(WHITE, fill) >= 4.5) {
    return "#ffffff";
  }
  if (contrastRatio(DARK_INK_RGB, fill) >= 4.5) {
    return DARK_INK;
  }
  return "#000000";
}

function ensureContrastInk(
  candidate: string,
  backdrop: Rgb,
  doc?: Document | null,
): string {
  const rgba = resolveCssColorRgba(candidate, doc);
  if (!rgba) {
    return candidate;
  }
  const rgb = composite(rgba, backdrop);
  return contrastRatio(rgb, backdrop) >= 4.5 ? candidate : bestInkForRgb(backdrop);
}

function pickBrandInk(
  color: string,
  fallbackInk: string,
  backdrop: Rgb,
  doc?: Document | null,
): string {
  const rgba = resolveCssColorRgba(color, doc);
  if (!rgba) {
    return fallbackInk;
  }
  return contrastRatio(composite(rgba, backdrop), backdrop) >= 4.5
    ? color
    : fallbackInk;
}

function resolveOpaqueRgb(color: string, backdrop: Rgb, doc?: Document | null): Rgb {
  const rgba = resolveCssColorRgba(color, doc);
  return rgba ? composite(rgba, backdrop) : backdrop;
}

function composite(rgba: Rgba, backdrop: Rgb): Rgb {
  const [r, g, b, alpha] = rgba;
  if (alpha >= 1) {
    return [r, g, b];
  }
  const inv = 1 - alpha;
  return [
    Math.round(r * alpha + backdrop[0] * inv),
    Math.round(g * alpha + backdrop[1] * inv),
    Math.round(b * alpha + backdrop[2] * inv),
  ];
}

function resolveCssColorRgba(color: string, doc?: Document | null): Rgba | null {
  const direct = parseDirectColor(color);
  if (direct) {
    return direct;
  }
  if (!doc) {
    return null;
  }
  const probe = doc.createElement("span");
  probe.style.display = "none";
  probe.style.color = color;
  const normalized = probe.style.color;
  if (!normalized) {
    return null;
  }
  const fromStyle = parseDirectColor(normalized);
  if (fromStyle) {
    return fromStyle;
  }
  let resolved = normalized;
  const container = doc.body ?? doc.documentElement;
  if (container && typeof doc.defaultView?.getComputedStyle === "function") {
    container.appendChild(probe);
    try {
      const computed = doc.defaultView.getComputedStyle(probe).color;
      if (computed) {
        const fromComputed = parseDirectColor(computed);
        if (fromComputed) {
          return fromComputed;
        }
        resolved = computed;
      }
    } finally {
      probe.remove();
    }
  }
  // Browser path for CSS Color 4 values (e.g. oklch(), lab(), color()).
  try {
    const canvas = doc.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (ctx) {
      ctx.fillStyle = "rgba(0, 0, 0, 0)";
      ctx.fillStyle = resolved;
      ctx.fillRect(0, 0, 1, 1);
      const data = ctx.getImageData(0, 0, 1, 1).data;
      const alpha = (data[3] ?? 0) / 255;
      if (alpha > 0) {
        return [data[0] ?? 0, data[1] ?? 0, data[2] ?? 0, alpha];
      }
    }
  } catch {
    // Non-browser DOM without canvas support.
  }
  return null;
}

function parseDirectColor(color: string): Rgba | null {
  const trimmed = color.trim();
  const hex = parseHexColor(trimmed);
  if (hex) {
    return hex;
  }
  const rgbMatch =
    /^rgba?\(\s*([0-9.]+%?)\s*[,\s]\s*([0-9.]+%?)\s*[,\s]\s*([0-9.]+%?)(?:\s*[,/]\s*([0-9.]+%?))?\s*\)$/i.exec(
      trimmed,
    );
  if (!rgbMatch) {
    return null;
  }
  const channels = [rgbMatch[1], rgbMatch[2], rgbMatch[3]].map(parseRgbChannel);
  const alpha = parseAlphaChannel(rgbMatch[4]);
  if (
    alpha === null ||
    !channels.every((channel): channel is number => channel !== null)
  ) {
    return null;
  }
  return [channels[0] as number, channels[1] as number, channels[2] as number, alpha];
}

function parseAlphaChannel(token: string | undefined): number | null {
  if (!token) {
    return 1;
  }
  const raw = token.endsWith("%") ? Number(token.slice(0, -1)) / 100 : Number(token);
  return Number.isFinite(raw) ? Math.max(0, Math.min(1, raw)) : null;
}

function parseRgbChannel(token: string | undefined): number | null {
  if (!token) {
    return null;
  }
  const num = token.endsWith("%")
    ? (Number(token.slice(0, -1)) / 100) * 255
    : Number(token);
  return Number.isFinite(num) ? Math.max(0, Math.min(255, Math.round(num))) : null;
}

function parseHexColor(color: string): Rgba | null {
  if (!color.startsWith("#")) {
    return null;
  }
  const hex = color.slice(1);
  if ((hex.length === 3 || hex.length === 4) && /^[0-9a-f]+$/i.test(hex)) {
    const alpha =
      hex.length === 4
        ? Number.parseInt((hex[3] as string) + (hex[3] as string), 16) / 255
        : 1;
    return [
      Number.parseInt((hex[0] as string) + (hex[0] as string), 16),
      Number.parseInt((hex[1] as string) + (hex[1] as string), 16),
      Number.parseInt((hex[2] as string) + (hex[2] as string), 16),
      alpha,
    ];
  }
  if ((hex.length === 6 || hex.length === 8) && /^[0-9a-f]+$/i.test(hex)) {
    const alpha = hex.length === 8 ? Number.parseInt(hex.slice(6, 8), 16) / 255 : 1;
    return [
      Number.parseInt(hex.slice(0, 2), 16),
      Number.parseInt(hex.slice(2, 4), 16),
      Number.parseInt(hex.slice(4, 6), 16),
      alpha,
    ];
  }
  return null;
}

function relativeLuminance(r: number, g: number, b: number): number {
  const toLinear = (channel: number): number => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

/**
 * Resolve the explicit light/dark palettes from runtime config. Legacy flat
 * color fields are still accepted as a light-mode shorthand; only their brand
 * colors carry into dark mode, preserving the previous compatibility behavior.
 */
function resolveThemeTokens(
  theme: RuntimeTheme | undefined,
  effectiveScheme: "light" | "dark",
  requestedScheme: RuntimeTheme["colorScheme"],
): {
  colorScheme: "light" | "dark" | "system";
  palette: Required<RuntimeThemePalette>;
  fontFamily: string;
  radius: string;
} {
  const legacyPalette = pickThemePalette(theme);
  const legacyDarkBrand: Partial<RuntimeThemePalette> = {};
  if (legacyPalette.primaryColor) {
    legacyDarkBrand.primaryColor = legacyPalette.primaryColor;
  }
  if (legacyPalette.accentColor) {
    legacyDarkBrand.accentColor = legacyPalette.accentColor;
  }
  const light = {
    ...defaultThemeTokens.light,
    ...legacyPalette,
    ...theme?.light,
  };
  const dark = {
    ...defaultThemeTokens.dark,
    ...legacyDarkBrand,
    ...theme?.dark,
  };

  return {
    colorScheme: requestedScheme ?? defaultThemeTokens.colorScheme,
    palette: effectiveScheme === "dark" ? dark : light,
    fontFamily: theme?.fontFamily ?? defaultThemeTokens.fontFamily,
    radius: theme?.radius ?? defaultThemeTokens.radius,
  };
}

function pickThemePalette(
  theme: RuntimeTheme | undefined,
): Partial<RuntimeThemePalette> {
  if (!theme) {
    return {};
  }
  return {
    ...(theme.primaryColor ? { primaryColor: theme.primaryColor } : {}),
    ...(theme.accentColor ? { accentColor: theme.accentColor } : {}),
    ...(theme.backgroundColor ? { backgroundColor: theme.backgroundColor } : {}),
    ...(theme.surfaceColor ? { surfaceColor: theme.surfaceColor } : {}),
    ...(theme.textColor ? { textColor: theme.textColor } : {}),
    ...(theme.mutedTextColor ? { mutedTextColor: theme.mutedTextColor } : {}),
    ...(theme.borderColor ? { borderColor: theme.borderColor } : {}),
  };
}

function prefersDark(view: Window | null): boolean {
  return (
    typeof view?.matchMedia === "function" &&
    view.matchMedia("(prefers-color-scheme: dark)").matches
  );
}

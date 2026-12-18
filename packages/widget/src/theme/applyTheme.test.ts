import { describe, expect, it } from "vitest";

import { applyTheme } from "./applyTheme";

type Rgb = [number, number, number];

function parseHex(hex: string): [number, number, number, number] {
  const raw = hex.slice(1);
  if (raw.length === 6 || raw.length === 8) {
    return [
      Number.parseInt(raw.slice(0, 2), 16),
      Number.parseInt(raw.slice(2, 4), 16),
      Number.parseInt(raw.slice(4, 6), 16),
      raw.length === 8 ? Number.parseInt(raw.slice(6, 8), 16) / 255 : 1,
    ];
  }
  throw new Error(`Expected 6- or 8-digit hex color, got ${hex}`);
}

function compositeOver(fg: [number, number, number, number], bg: Rgb): Rgb {
  const [r, g, b, a] = fg;
  return [
    Math.round(r * a + bg[0] * (1 - a)),
    Math.round(g * a + bg[1] * (1 - a)),
    Math.round(b * a + bg[2] * (1 - a)),
  ];
}

function wcagContrast(a: Rgb, b: Rgb): number {
  const lum = ([r, g, b]: Rgb) => {
    const c = [r, g, b].map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

describe("applyTheme", () => {
  it("picks WCAG AA (>= 4.5:1) primary foregrounds across hex, rgb, mid-grey, named, and translucent fills", () => {
    // Anchor the independent oracle against a known WCAG reference value.
    expect(wcagContrast([118, 118, 118], [255, 255, 255])).toBeCloseTo(4.54, 2);

    const cases: Array<{
      primary: string;
      expectedFill: Rgb;
      surface?: string;
      background?: string;
    }> = [
      { primary: "#5834df", expectedFill: [88, 52, 223] },
      { primary: "#ad9aff", expectedFill: [173, 154, 255] },
      { primary: "rgb(255, 255, 255)", expectedFill: [255, 255, 255] },
      { primary: "rgb(0 0 0)", expectedFill: [0, 0, 0] },
      { primary: "#787878", expectedFill: [120, 120, 120] },
      { primary: "gold", expectedFill: [255, 215, 0] },
      { primary: "black", expectedFill: [0, 0, 0] },
      {
        primary: "#00000033",
        surface: "#00000000",
        background: "#ffffff",
        expectedFill: [204, 204, 204],
      },
    ];

    for (const { primary, expectedFill, surface, background } of cases) {
      const root = document.createElement("div");
      applyTheme(
        {
          colorScheme: "light",
          light: {
            primaryColor: primary,
            ...(surface ? { surfaceColor: surface } : {}),
            ...(background ? { backgroundColor: background } : {}),
          },
        },
        root,
        "light",
      );
      const fg = parseHex(root.style.getPropertyValue("--primary-foreground")).slice(
        0,
        3,
      ) as Rgb;
      expect(wcagContrast(fg, expectedFill)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("falls back --download-ink, --upload-ink, and --ring to accessible ink for pale brand colors", () => {
    const root = document.createElement("div");
    applyTheme(
      {
        colorScheme: "light",
        light: {
          primaryColor: "#c8c0ff",
          accentColor: "#ffd6e7",
          backgroundColor: "#f7f6ff",
          textColor: "#231b40",
        },
      },
      root,
      "light",
    );

    expect(root.style.getPropertyValue("--download-ink")).toBe("#231b40");
    expect(root.style.getPropertyValue("--upload-ink")).toBe("#231b40");
    expect(root.style.getPropertyValue("--ring")).toBe("#231b40");
  });

  it("maintains AA contrast for page, card, and muted text on mismatched custom backdrops", () => {
    const darkOnWhite = document.createElement("div");
    applyTheme(
      {
        colorScheme: "dark",
        dark: { backgroundColor: "#ffffff" },
      },
      darkOnWhite,
      "dark",
    );
    const white: Rgb = [255, 255, 255];
    const darkCard: Rgb = [37, 31, 64]; // default dark surfaceColor #251f40
    expect(
      wcagContrast(
        parseHex(darkOnWhite.style.getPropertyValue("--foreground")).slice(0, 3) as Rgb,
        white,
      ),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      wcagContrast(
        parseHex(darkOnWhite.style.getPropertyValue("--muted-foreground")).slice(
          0,
          3,
        ) as Rgb,
        white,
      ),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      wcagContrast(
        parseHex(darkOnWhite.style.getPropertyValue("--card-foreground")).slice(
          0,
          3,
        ) as Rgb,
        darkCard,
      ),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      wcagContrast(
        parseHex(darkOnWhite.style.getPropertyValue("--card-muted-foreground")).slice(
          0,
          3,
        ) as Rgb,
        darkCard,
      ),
    ).toBeGreaterThanOrEqual(4.5);

    const blackCard = document.createElement("div");
    applyTheme(
      {
        colorScheme: "light",
        light: {
          backgroundColor: "#ffffff",
          surfaceColor: "#000000",
          textColor: "#000000",
        },
      },
      blackCard,
      "light",
    );
    expect(
      wcagContrast(
        parseHex(blackCard.style.getPropertyValue("--card-foreground")).slice(
          0,
          3,
        ) as Rgb,
        [0, 0, 0],
      ),
    ).toBeGreaterThanOrEqual(4.5);

    const translucent = document.createElement("div");
    applyTheme(
      {
        colorScheme: "dark",
        dark: {
          backgroundColor: "#ffffff",
          surfaceColor: "#00000000",
          primaryColor: "#00000033",
        },
      },
      translucent,
      "dark",
    );
    const fillRgb = compositeOver(parseHex("#00000033"), white);
    expect(
      wcagContrast(
        parseHex(translucent.style.getPropertyValue("--primary-foreground")).slice(
          0,
          3,
        ) as Rgb,
        fillRgb,
      ),
    ).toBeGreaterThanOrEqual(4.5);
  });
});

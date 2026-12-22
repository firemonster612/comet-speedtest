# @comet-speedtest/widget

Comet's speed test UI as one React component. It is the same widget the Comet
production app renders, with prebuilt CSS that styles only the widget. No
Tailwind, path alias, or global CSS needed.

```sh
pnpm add @comet-speedtest/widget @comet-speedtest/core
```

`react` and `react-dom` 19 and `@comet-speedtest/core` are peer dependencies, so
the widget shares one engine with your own code. Base UI, lucide and the other UI libraries come with the widget.

## Usage

```tsx
import { SpeedTestWidget } from "@comet-speedtest/widget";
import "@comet-speedtest/widget/styles.css";

<SpeedTestWidget config={config} colorScheme="dark" onResult={save}>
  <MyPanel />
</SpeedTestWidget>;
```

`config` is a `SpeedTestConfig`: a raw runtime config, or one already normalized
with `normalizeConfig` / `loadAndNormalizeConfig` from `@comet-speedtest/core`.
Relative targets in a normalized config stay resolved against the `baseUrl` it
was normalized with, so the widget can test against another origin. The
config's `brand`, `content` and `theme` sections style the widget; the props of
the same names override only the keys they set.

The widget tests `config.targets`. It doesn't pick between `targetProfiles`; to
honor them, select a profile first and pass the resulting config:

```ts
import { selectConfiguredTarget } from "@comet-speedtest/core";

const { config: selected } = await selectConfiguredTarget(config, { signal });
// <SpeedTestWidget config={selected} />
```

To try it locally before you have endpoints, install `@comet-speedtest/mock`
as a devDependency and enable its Vite plugin in a mock mode, so a normal
`vite` dev server still talks to your real endpoints:

```ts
// vite.config.ts
import { cometMockEndpoints } from "@comet-speedtest/mock";

export default defineConfig(({ mode }) => ({
  plugins: [react(), ...(mode === "mock" ? [cometMockEndpoints()] : [])],
}));
```

Run it with `vite --mode mock`. The dev server then answers
`/speedtest/download/large.bin`, `/speedtest/upload` and `/speedtest/latency`,
or the target paths in `public/comet.config.json` if you have one. Point your
config's targets at those paths, as the example below does.

Update the widget by bumping the package version.

## Props

| Prop                    | Type                                                 | Notes                                                                                                                             |
| ----------------------- | ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `config`                | `SpeedTestConfig`                                    | Required. Targets and test settings.                                                                                              |
| `theme`                 | `RuntimeTheme`                                       | Palette, font and radius. Overrides the keys it sets in the config's `theme`.                                                     |
| `colorScheme`           | `"light" \| "dark" \| "system"`                      | Controlled color scheme. Defaults to `theme.colorScheme`, then `"system"`. `"system"` follows the OS live.                        |
| `brand`                 | `RuntimeBrand`                                       | Name, `logoUrl`, `logoDarkUrl` (dark mode), `homeUrl` (links the brand), `serverLabel`. Overrides `brand`.                        |
| `content`               | `RuntimeContent`                                     | Title, subtitle, labels and status copy. Overrides the keys it sets in the config's `content`.                                    |
| `indeterminateProgress` | `boolean`                                            | Show a spinning arc without a percentage for variable-length tests. The arc stays still with reduced motion. Defaults to `false`. |
| `beforeStart`           | `() => boolean \| Promise<boolean>`                  | Checked before every start, including Run again and retries. Return false to stay idle quietly.                                   |
| `beforeStartTimeoutMs`  | `number`                                             | Maximum wait for the check. Defaults to 10,000 ms.                                                                                |
| `onStart`               | `({ runId }) => void`                                | Called once a run has started. `runId` is the engine's id for the run, the same one `result.runId` carries.                       |
| `onResult`              | `(result: SpeedTestResult) => void \| Promise<void>` | Called with each completed run's result.                                                                                          |
| `onError`               | `(error: SpeedTestError) => void`                    | Reports check errors and timeouts, run failures and deliberate stops (`"aborted"`).                                               |
| `belowSpeeds`           | `ReactNode`                                          | Optional content between speed readings and idle latency.                                                                         |
| `children`              | `ReactNode`                                          | The slot. See below.                                                                                                              |

To ignore deliberate stops, check the code: `if (error.code !== "aborted") report(error)`.

The package exports `SpeedTestWidget`, `ThemeToggle`, `SpeedTestWidgetProps`,
`ThemeToggleProps` and `ColorScheme`. Everything else is internal.

## Styles

`@comet-speedtest/widget/styles.css` is plain, prebuilt CSS. Import it once.

- Every rule is inside `@scope (.comet) to (.ls-slot > *)`, and the widget's
  root carries the `comet` class. Nothing matches outside it: no `:root`,
  `html`, `body` or element-wide rules, no global reset. The build fails if a
  rule escapes.
- The widget's reset is scoped too. It names each element the widget renders,
  so it beats a host's element rules (`button { … }`, `h1 { … }`) for margin,
  padding, border, background, color and font. A host rule with higher
  specificity (`.page button { … }`), or one for a property the reset leaves
  alone, can still reach in.
- Your content in the slot is outside that scope: it keeps your own styles,
  Tailwind utilities included.
- The only global rules are the font (`@font-face` for "Comet Space Grotesk",
  shipped in the package), the `ls-*` keyframes, and Tailwind's `@property`
  registrations for its `--tw-*` variables.
- Reduced motion (`prefers-reduced-motion: reduce`) stops the widget's own
  animations and nothing else.

## Theming

The theme lives on the widget root, never on the document. The widget computes
its tokens from `theme` and the effective color scheme and sets them as CSS
custom properties on its root, along with `data-color-scheme` (the requested
scheme) and `data-effective-color-scheme` (`light` or `dark`). Host tokens with
the same names (`:root { --primary: … }`) don't reach the widget, and the
widget's tokens don't reach the host.

Content in the slot inherits these tokens, so a panel can use them:

| Token                               | Use                                           |
| ----------------------------------- | --------------------------------------------- |
| `--background`, `--foreground`      | Page surface and text                         |
| `--card`, `--card-foreground`       | Raised surfaces                               |
| `--muted`, `--muted-foreground`     | Quiet surfaces and secondary text             |
| `--primary`, `--primary-foreground` | Brand fill and its text                       |
| `--accent`, `--accent-foreground`   | Second brand color                            |
| `--destructive`                     | Errors                                        |
| `--border`, `--ring`                | Borders and focus rings                       |
| `--download-ink`, `--upload-ink`    | Download and upload readings (AA on the page) |
| `--font`, `--radius`                | Font stack and corner radius                  |

### Color scheme

`colorScheme` is controlled: your app owns the light/dark/system preference and
passes it down. `ThemeToggle` is a matching control:

```tsx
import { normalizeConfig } from "@comet-speedtest/core";
import {
  type ColorScheme,
  SpeedTestWidget,
  ThemeToggle,
} from "@comet-speedtest/widget";
import "@comet-speedtest/widget/styles.css";
import { useState } from "react";

const config = normalizeConfig({
  brand: { name: "Acme" },
  content: { title: "Acme Speed Test" },
  theme: { light: { primaryColor: "#0055cc" } },
  targets: {
    download: "/speedtest/download/large.bin",
    upload: "/speedtest/upload",
    latency: "/speedtest/latency",
  },
});

export function SpeedTest() {
  const [scheme, setScheme] = useState<ColorScheme>("system");
  return (
    <>
      <ThemeToggle value={scheme} onChange={setScheme} />
      <SpeedTestWidget
        colorScheme={scheme}
        config={config}
        onError={(error) => {
          if (error.code !== "aborted") {
            console.error(error);
          }
        }}
      />
    </>
  );
}
```

`ThemeToggle` cycles system → light → dark. It works anywhere on the page: it
carries its own `comet` scope and draws with Comet's default palette for the
chosen scheme.

## The slot

Use `belowSpeeds` to show a related measurement alongside the test results,
for example `<SpeedTestWidget config={config} belowSpeeds={<RouterSpeed />} />`.
It appears between the speed readings and idle latency whenever the widget
shows readings, including partial results. It has the same CSS isolation as
the children slot. Omit it to keep the default layout.

`children` render below the results, inside the widget root. They share its
width (the same column as the results sheet), its spacing and its theme tokens,
so a diagnostics panel or a notice looks like part of the widget. The slot is
hidden while empty.

## Test hooks

These attributes are stable: they keep their names and meaning across releases.

| Selector                  | Element                                                                         |
| ------------------------- | ------------------------------------------------------------------------------- |
| `[data-comet="widget"]`   | The root. `data-status` is `idle`, `running`, `complete`, `error` or `aborted`. |
| `[data-comet="action"]`   | The start / stop / restart button.                                              |
| `[data-comet="status"]`   | The status line (`aria-live`). Visually hidden while idle or running.           |
| `[data-comet-metric="…"]` | A result readout. Values are below.                                             |
| `[data-comet="error"]`    | The error notice.                                                               |

`data-comet-metric` is one of `download`, `upload`, `idle-latency`,
`download-latency`, `upload-latency`, `jitter` or `data-resent`. Its
`data-comet-value` is the raw number: bits per second for `download` and
`upload`, a share from 0 to 1 for `data-resent`, milliseconds for the rest. It is absent while the reading is missing, including a direction that
couldn't be measured, which shows `content.unmeasuredNote` instead. Finished phases expose their
values during the run. Jitter and loaded latencies stay in the DOM while the
Details button is collapsed.

```ts
const download = page.locator('[data-comet-metric="download"]');
await expect(download).toHaveAttribute("data-comet-value", /^\d/);
```

The older `.ls-widget[data-status]` and `.ls-launch` selectors still work.

## Migrating from a `--source` copy

Apps generated with `create-app --source` before this package copied the UI into
`src/comet-ui`. To switch:

1. Install the widget and import `SpeedTestWidget`, `ThemeToggle` and
   `@comet-speedtest/widget/styles.css` from the package.
2. Delete `src/comet-ui`, and Tailwind, the `@/` alias and the UI libraries if
   nothing else uses them.
3. `CometThemeProvider` is gone: the widget themes itself. Pass the preference
   as `colorScheme` (and `theme` for the palette) instead.
4. Global page styles (`body` background, margin) are now yours to set.

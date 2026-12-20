# Widget theme tokens

To match the default widget, use the palette below and the **runtime mixes**
for secondary and muted fills. To read a live theme, use
`getComputedStyle(widgetRoot).getPropertyValue("--primary")` on the
`.comet` element. The widget scopes its styles there. The host page can
have different values for the same names.

## Config fields

[Core defaults](../../packages/core/src/config/defaults.ts) set
`theme.colorScheme` to `"system"`. This follows the OS, including changes
while the widget is mounted. Use `"light"` or `"dark"` to pin a palette.
The widget's `colorScheme` prop takes precedence. The root's
`data-effective-color-scheme` records the resulting `light` or `dark` choice.

Each row names a field in both `theme.light` and `theme.dark`. For example,
`theme.dark.primaryColor` sets the dark primary fill.

| Field             | Light     | Dark      | Use                                          |
| ----------------- | --------- | --------- | -------------------------------------------- |
| `primaryColor`    | `#5834df` | `#ad9aff` | Primary buttons, download and focus          |
| `accentColor`     | `#be2063` | `#ff83b7` | Upload and accent fills                      |
| `backgroundColor` | `#f7f6ff` | `#1b1633` | Widget backdrop                              |
| `surfaceColor`    | `#ffffff` | `#251f40` | Cards, popovers and the base for mixed fills |
| `textColor`       | `#231b40` | `#f7f5ff` | Main, card and popover text                  |
| `mutedTextColor`  | `#5e5776` | `#beb7d7` | Labels and supporting text                   |
| `borderColor`     | `#d9d5ea` | `#484161` | Dividers, outlines and the progress track    |

Both schemes use `theme.radius` of `6px` for the base corner radius and
the following `theme.fontFamily` for widget text. The stylesheet bundles
the Latin face of Comet Space Grotesk at weights 300 through 700.

```css
font-family:
  "Comet Space Grotesk", "Avenir Next", "Helvetica Neue", ui-sans-serif, system-ui,
  sans-serif;
```

## CSS properties and Tailwind names

[styles.css](../../packages/widget/src/styles.css) declares the properties in
the first column. [theme.css](../../packages/widget/src/theme.css) gives them
Tailwind aliases via `@theme inline reference`. For example, `--color-card`
maps to `var(--card)`, so `bg-card` reads `--card` directly. Tailwind does
not emit these aliases as global variables. A blank alias means the widget
uses the property directly.

| Root property              | Tailwind alias                   | Light              | Dark               | Use                                            |
| -------------------------- | -------------------------------- | ------------------ | ------------------ | ---------------------------------------------- |
| `--background`             | `--color-background`             | `#f7f6ff`          | `#1b1633`          | Widget background                              |
| `--foreground`             | `--color-foreground`             | `#231b40`          | `#f7f5ff`          | Default text and icons                         |
| `--card`                   | `--color-card`                   | `#ffffff`          | `#251f40`          | Card, alert and button surfaces                |
| `--card-foreground`        | `--color-card-foreground`        | `#231b40`          | `#f7f5ff`          | Text on card surfaces                          |
| `--popover`                | `--color-popover`                | `#ffffff`          | `#251f40`          | Chart tooltip background and point fill        |
| `--popover-foreground`     | `--color-popover-foreground`     | `#231b40`          | `#f7f5ff`          | Chart tooltip text                             |
| `--primary`                | `--color-primary`                | `#5834df`          | `#ad9aff`          | Primary button fill                            |
| `--primary-foreground`     | `--color-primary-foreground`     | `#ffffff`          | `#0b1014`          | Primary button text and icons                  |
| `--secondary`              | `--color-secondary`              | `#e8e6f4`          | `#3e385b`          | Secondary button fill before runtime mixing    |
| `--secondary-foreground`   | `--color-secondary-foreground`   | `#231b40`          | `#f7f5ff`          | Secondary button text                          |
| `--muted`                  | `--color-muted`                  | `#f0eef9`          | `#352f4d`          | Hover and expanded fills before runtime mixing |
| `--muted-foreground`       | `--color-muted-foreground`       | `#5e5776`          | `#beb7d7`          | Subtitle, labels, units and chart ticks        |
| `--card-muted-foreground`  |                                  | `#5e5776`          | `#beb7d7`          | Supporting text on card surfaces               |
| `--accent`                 | `--color-accent`                 | `#be2063`          | `#ff83b7`          | Accent fill and upload color source            |
| `--accent-foreground`      | `--color-accent-foreground`      | `#ffffff`          | `#0b1014`          | Text on solid accent fills                     |
| `--destructive`            | `--color-destructive`            | `#ac1241`          | `#ff94a9`          | Error notices and invalid controls             |
| `--destructive-foreground` | `--color-destructive-foreground` | `#ffffff`          | `#0b1014`          | Text on solid destructive fills                |
| `--border`                 | `--color-border`                 | `#d9d5ea`          | `#484161`          | Borders, separators and progress track         |
| `--input`                  | `--color-input`                  | 10% card mix       | 10% card mix       | Outlined control borders                       |
| `--download-ink`           |                                  | `#5834df`          | `#ad9aff`          | Download reading, chart line and idle ring     |
| `--upload-ink`             |                                  | `#be2063`          | `#ff83b7`          | Upload reading and chart line                  |
| `--ring`                   | `--color-ring`                   | `#5834df`          | `#ad9aff`          | Keyboard focus outlines and rings              |
| `--font`                   | `--font-sans`                    | `theme.fontFamily` | `theme.fontFamily` | Widget font stack shown above                  |

In both schemes, `--input` is exactly
`color-mix(in srgb, var(--card) 10%, var(--muted-foreground))`. The two
inks start as `var(--primary)` and `var(--accent)`, respectively.

| Radius        | Definition                  | Light  | Dark   | Use                                                |
| ------------- | --------------------------- | ------ | ------ | -------------------------------------------------- |
| `--radius`    | `theme.radius`              | `6px`  | `6px`  | Root value for all four sizes                      |
| `--radius-sm` | `calc(var(--radius) - 4px)` | `2px`  | `2px`  | `rounded-sm`                                       |
| `--radius-md` | `calc(var(--radius) - 2px)` | `4px`  | `4px`  | `rounded-md` and small buttons                     |
| `--radius-lg` | `var(--radius)`             | `6px`  | `6px`  | `rounded-lg`, including buttons and chart tooltips |
| `--radius-xl` | `calc(var(--radius) + 4px)` | `10px` | `10px` | `rounded-xl`                                       |

The root declares `--radius` and `--radius-md`. Tailwind inlines the four
size definitions into utilities.

## Runtime mixes and contrast

[applyTheme](../../packages/widget/src/theme/applyTheme.ts) sets these
inline values once the widget mounts. For custom palettes, substitute the
card color and its contrast-checked foreground in the same proportions.

| Property      | Light                                       | Dark                                        |
| ------------- | ------------------------------------------- | ------------------------------------------- |
| `--secondary` | `color-mix(in oklab, #ffffff 89%, #231b40)` | `color-mix(in oklab, #251f40 85%, #f7f5ff)` |
| `--muted`     | `color-mix(in oklab, #ffffff 94%, #231b40)` | `color-mix(in oklab, #251f40 91%, #f7f5ff)` |

For custom colors the widget checks text against the page and card separately.
It composites translucent fills over the card and chooses white, dark ink
(`#0b1014`) or black for contrast. If a brand color falls below 4.5:1
against the page, its reading uses the page foreground. The focus ring
follows the download ink.

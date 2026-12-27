---
title: "Override a token"
description: "Change a house token in a consumer stylesheet: which selector beats the emitted rules, why a bare :root override silently stops working, and when to override a seed instead."
sidebar:
  order: 2
---

## Which rule wins?

The sheet emits three rules for Paper. In HTML, `:root` matches `<html>`.
Set `data-theme="light"` or `data-theme="dark"` there to force a mode.
Remove the attribute to follow the system preference.

| Selector                         | Specificity | When it applies                                      |
| -------------------------------- | ----------- | ---------------------------------------------------- |
| `:root`                          | (0,1,0)     | Always supplies Paper light, fonts and shared tokens. |
| `:root:not([data-theme='light'])` | (0,2,0)     | The system prefers dark and light is not forced.      |
| `:root[data-theme='dark']`        | (0,2,0)     | The host forces dark.                                |

A later `:root` rule can replace the base `--brand` value. Both dark rules
have higher specificity, so the brand reverts when either matches.

## Use the same value in both modes

Repeat `:root` to match the dark rules' specificity of (0,2,0). Place the
override after the sheet so it wins the tie.

```css
:root:root {
  --brand: var(--info);
  --r-2: 4px;
}
```

In React, pass the override string through `extra`.

```tsx
import { SmithersUiStyles } from "@smthrs/ui"

<SmithersUiStyles withTheme extra={brandOverrides} />
```

## Map host tokens to Paper

If the host already defines its own colors, reference them directly.

```ts
export const houseBridgeCss = `:root, :root[data-theme='light'], :root[data-theme='dark'] {
  --font-sans: var(--house-font-ui);
  --bg: var(--house-background);
  --text: var(--house-foreground);
  --surface: var(--house-surface-raised);
  --brand: var(--house-accent);
  --r-2: var(--house-radius-md);
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme='light']) {
    --bg: var(--house-background);
    --text: var(--house-foreground);
    --surface: var(--house-surface-raised);
    --brand: var(--house-accent);
  }
}
`
```

Place the bridge after the sheet. The media query covers system dark when
`data-theme` is absent. [Audit the resulting colors](./audit-a-color-pair.md)
in both modes.

## Override the seed color

The sheet derives tints and borders from semantic colors with `color-mix`.

```css
--brand-soft: color-mix(in srgb, var(--brand) 10%, var(--surface));
--brand-border: color-mix(in srgb, var(--brand) 40%, transparent);
--ring: color-mix(in srgb, var(--brand) 22%, transparent);
```

Changing `--brand` on the root also updates the brand tints, borders and
focus ring. Check the contrast of brand text on `--brand-soft` after a change.

## Supply custom host variants

To replace both Paper variants in your application, append your own rules
after `workflowUiStyles`. The host controls these rules. Serializing a variant
does not register a palette or change what `findTheme` returns.

```ts
import { serializeThemeVariant, themeRegistry, workflowUiStyles } from "@smthrs/ui-styleguide"
import type { ThemeVariantTokens } from "@smthrs/ui-styleguide"

const light: ThemeVariantTokens = { ...themeRegistry["paper"].light, brand: "#a01548" }
const dark: ThemeVariantTokens = { ...themeRegistry["paper"].dark, brand: "#ff85a1" }

const houseTheme = [
  workflowUiStyles,
  `:root { ${serializeThemeVariant(light)}; }`,
  `@media (prefers-color-scheme: dark) { :root:not([data-theme='light']) { ${
    serializeThemeVariant(dark)
  }; } }`,
  `:root[data-theme='dark'] { ${serializeThemeVariant(dark)}; }`
].join("\n")
```

The rules match the built-in selectors in the same order. Leave `fonts` off
so a host's `:root` font override still wins in dark mode.

`serializeThemeVariant` validates every token as it goes. A missing key, a
non-string, a value over 160 characters, or one that is not a hex or numeric
`rgb()`/`rgba()` color, RGB channel triple, or shadow recipe throws a
`TypeError` naming the property, because the result is interpolated into a
stylesheet verbatim. The function rejects accessors and reads own data properties,
so a getter cannot return one value to the check and another to the output.

## What you cannot override this way

`@smthrs/ui` deliberately emits no `:root` token block of its own, because the
styleguide already defines page-global `--primary`, `--accent`, and `--muted`
aliases with different meanings than shadcn's. Its bridge lives inside `var()`
expressions instead. If you are recoloring components, override the house token
the bridge reads, not the shadcn name.

## Related

- [Theming](../theming.md)
- [Token reference](../reference/tokens.md)
- [Embed a stylesheet](./embed-a-stylesheet.md)

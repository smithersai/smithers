# Smithers Paper

Load `@smthrs/ui/design.css` once. Put `class="sm-paper"` on the surface and
optionally add `sm-grid` for the canvas. Set `data-theme="light"` or
`data-theme="dark"` on that surface to override the OS. Use Geist and GeistMono
from the CI site font loader, or keep the system fallbacks.

- `@smthrs/ui/design` exports `paperTokens`, `paperVars` and `PaperRole`.
  Use `paperVars.ink` or CSS `var(--sm-ink)`. Roles include paper, surface,
  wash, ink, muted, line, rule, brand, onBrand, focus, success, warning,
  danger, run and ran. Fonts are `--sm-sans` and `--sm-mono`.
- `@smthrs/ui/effect` exports `button(h, label, options?)`,
  `badge(h, label, variant?)`, `field(h, { name, label, ... })`,
  `card(h, { title, description?, action?, content, footer? })` and
  `segment(h, { name, label, options, value })` for Effect UI Html.H.
- React hosts keep Button, Badge, Input, Card and their existing props from
  `@smthrs/ui`. Both renderers use the same slots and variant classes.
- Static docs can copy `design/paper.css` or run `node design/build.mjs --export <directory>`
  from this package to export paper.css and paper.json together.

## Use in a view

The catalog entries are `@smthrs/ui` for React and `@effect/ui` for Effect UI.
Both use the package's Button and Badge CVA recipes. The native input, radio
group and button support keyboard navigation without client scripting.

```ts
import { badge, button, card, field, segment } from "@smthrs/ui/effect"
import "@smthrs/ui/design.css"

// Inside an Html.component view, return messages to the host's update function.
const view = (h, model) => h.div.class("sm-paper").children(card(h, {
  title: "Checks",
  action: badge(h, "Ready", "success"),
  content: h.div.children(
    field(h, { name: "branch", label: "Branch", value: model.branch,
      onInput: branch => ({ _tag: "Branch", branch }) }),
    segment(h, { name: "scope", label: "Scope", value: model.scope,
      options: [{ value: "all", label: "All" }, { value: "affected", label: "Affected" }],
      onChange: scope => ({ _tag: "Scope", scope }) })
  ),
  footer: button(h, "Run", { variant: "solid", busy: model.busy,
    onClick: () => ({ _tag: "Run" }) })
}))
```

Buttons default to `type="button"`. For native forms pass `type: "submit"` or
`"reset"`. Use unique field ids and group names within a form. A field's
`error` connects the message with `aria-describedby`. For a static form omit
`onChange` and `onInput` and let native controls own their edits.

```tsx
import { Button, Card, CardContent, CardHeader, CardTitle } from "@smthrs/ui"
import "@smthrs/ui/design.css"

const preview = <div className="sm-paper sm-grid" data-theme="light">
  <Card>
    <CardHeader><CardTitle>Checks</CardTitle></CardHeader>
    <CardContent><Button variant="outline">Inspect</Button></CardContent>
  </Card>
</div>
```

## VibeLang and static docs

```vibe
import { renderPaper } from "@smthrs/ui/effect/server"
import { badge } from "@smthrs/ui/effect"

export effect function example() {
  return try renderPaper(h => badge(h, "Reused", "success"))
}
```

The server entry requires VibeLang. It returns static HTML inside
`<main class="sm-paper sm-grid">`. Include the stylesheet in the host document.
The pure builders and token entry work without a VibeLang loader. External
docs can vendor the exported pair at a pinned revision, link paper.css and read
paper.json's light, dark and common maps. Each key maps to `--sm-<key>`.

Edit `src/design/tokens.ts` or `design/source.css`, then run `pnpm design:build`.
Tailwind compiles only the applied utilities. The checked-in CSS needs no
consumer build plugin. Check with `pnpm design:check`,
`vibelang -p design/tsconfig.json --noEmit` and
`node --import vibelang/register --test design/paper.test.mjs`.
The CI playground has examples at `#paper`, `#buttons`, `#badges` and
`#paper-tokens`. Run `node --test packages/ci/scripts/playground.browser.mjs`
from the repository root.

## Smithers identity

Use [Double Take](../../../../apps/mvp/scripts/factory/web/mark.svg) with a single product name.
The S repeats the tab and socket from a Flows block. The shared SVG switches
from violet (`#6146ca`) to lavender (`#bdaaff`) on dark surfaces and uses
shorter teeth at 16–24 px. Keep its square viewBox and transparent margin.
The Agent site uses a static tab for its favicon and styles its mark in the
external stylesheet to preserve its content security policy.

[Download the primary and secondary artwork](logos/README.md) for light and dark
backgrounds, including the compact icons and Smithers and Flows lettering.

React hosts can render
`<ProductMark label="Flows" src="/favicon.svg" />`. The icon is decorative.
The defaults are Smithers and `/icon.svg`. Keep `Wordmark` for the six-line text artwork.

Pair `signal` with `onSignal` for the primary action. Use `brand` for links and
selected text, `focus` for keyboard focus and `gridDot` on `wash` for the canvas.
Reserve status colors for outcomes. Keep the same meaning when the theme changes.
`identity.css` exposes the variables alone to standalone pages. Load `type.css`
from a workspace build for the local Geist fonts.

After changing Double Take or Paper roles, run these from the repository root.

```sh
node packages/smithers/ui/design/sync-identity.mjs
node packages/smithers/ui/design/build.mjs
node packages/smithers/ui/ui-styleguide/scripts/generate-theme-registry.ts
node apps/bazel-site/sync-paper.mjs
node apps/mvp/scripts/render-icons.mjs
sh apps/mvp/scripts/render-social-card.sh
node apps/site/scripts/render-og.mjs
node packages/ci/scripts/site/build.mjs
node apps/factory-site/build.mjs
node --test packages/smithers/ui/design/identity.test.mjs packages/smithers/ui/design/marketing.test.mjs packages/smithers/ui/design/surfaces.test.mjs
```

Keep the standalone fallbacks in `ui-css/src/tokens.ts` in sync. The CSS contract
tests compare them against the light theme. The styleguide has a generated palette
in its own package so installed copies can rebuild without this workspace.

Some pages repeat a few colors because they can't load the stylesheet: page heads,
the app's first paint and install manifest, the Agent stylesheet, the docs
diagrams' fallbacks, the CLI's browser pages, the CI replay report and release
cards. `surfaces.test.mjs` names any copy that no longer matches.
`sync-identity.mjs` also writes the Geist files into the Agent Worker.

Geist Mono joins `--`, `//` and `...` into one shape. Set `font-variant-ligatures: none`
on commands and code. A `font` shorthand resets it, so put it after the shorthand.

## Link previews, slides and videos

[`marketing.mjs`](marketing.mjs) holds the card copy and artwork for every
product. To change a card, edit `cards` and regenerate the artwork.

```sh
node apps/site/scripts/render-og.mjs
```

The renderer writes 1200 × 630 PNGs to `apps/sh/public/brand-assets`, the logo cards for
the hosted apps and the documentation card. Point `og:image` and `twitter:image`
at `https://smithers.sh/brand-assets/smithers-<product>.png` and set
`twitter:card` to `summary_large_image`. Publish smithers.sh before a site that
uses a new card.

The [social card picker](https://smithers.sh/brand#cards) offers the published
artwork as individual downloads and a ZIP. The build uses Info-ZIP and
reads the product names from the same list. Exclude unlisted campaigns in
`apps/sh/scripts/brand.mjs`.

To generate one slide or card, pass the text and an output path.

```sh
node apps/site/scripts/render-og.mjs --cover slide light "Build a flow" "From a first run to a reusable check." cover.png
```

`slide` renders 1920 × 1080, `social` 1200 × 630 and `github` 1280 × 640, in
`light` or `dark`. GitHub has no API for a repository's social preview, so upload
the `github` image under **Settings > General > Social preview**. Text
that does not fit stops the command. Keep private decks outside this repository.

Demo captions, code slides and the Release Review App embed the same mark, colors
and fonts through [`demos/harness/brand.ts`](../../../../demos/harness/brand.ts).
Changing any of those sources re-records the demos that show them.

## Product navigation

Include `<smithers-products current="ci"></smithers-products>` beside the
wordmark and load `design/product-menu.js` once. The native popover shares
the page's Paper theme. Use a current key from the product list. Keep the
existing navigation available to browsers without popovers or scripting.

After editing the menu, run `node packages/smithers/ui/design/sync-identity.mjs`
for Flows, `node apps/bazel-site/sync-paper.mjs` for Bazel and
`node packages/ci/scripts/site/build.mjs` for CI. The Factory, Vite and
Starlight builds include it directly.

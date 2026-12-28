---
name: smithers-design
description: Design, restyle or review Smithers pages, product UI, diagrams and brand assets in this repository. Use for visual polish, responsive layout, typography, logos and brand consistency, including the Smithers CI homepage.
---

# Smithers design

Open the current page and its source together. Identify the mark, type, colors and layout
the user wants to keep. When an open tab and a fresh build differ, compare both before
changing anything. Use outside references for the specific qualities requested, such as
spacing or hierarchy. Keep the Smithers identity unless the user asks to change it.

## Use the original artwork

Use the [Double Take S](../../../apps/mvp/scripts/factory/web/mark.svg) beside one product name.
Use the violet drawing on light surfaces, lavender on dark, and the shorter tab
and socket at 16–24 px. The shared SVG handles these sizes and themes.
Use the [primary and secondary exports](../../../packages/smithers/ui/design/logos/README.md)
for fixed backgrounds. The secondary Signal version adds a yellow crossbar.
Keep the primary Agent version beside yellow actions.
React views can import `ProductMark` from `@smthrs/ui`. Supply a label and the path to the
local mark if the defaults differ. Keep the six-line `WORDMARK` for monospaced output.
Use [Paper roles and the asset sync](../../../packages/smithers/ui/design/README.md) for
standalone sites. Reserve yellow for one focal action or selection. Keep semantic colors
for workflow blocks and run states. Respect the chosen theme and reduced motion.

## Match the surface

| Surface | Source and visual cues |
| --- | --- |
| Smithers CI | [Homepage CSS](../../../packages/ci/scripts/site/home.css) and [demo](../../../packages/ci/scripts/site/circuit.svg). Geist for text, Geist Mono for files and code. Hairline grid, neutral ground, italic speed cue and green for reuse. Keep selected inputs and their paths legible in both schemes. Reuse the [font loader](../../../packages/ci/scripts/site/shell.mjs) with its [license](../../../packages/ci/scripts/site/fonts/OFL.txt). |
| CI documentation | [Shared styles](../../../packages/ci/scripts/site/style.css) and [guide](../../../packages/ci/scripts/site/guide.css). Keep the reading column and existing chart keys. Use the linked diagrams and benchmark details to explain claims. |
| smithers.sh | [Homepage](../../../apps/sh/src/ui/LandingView.ts) and [docs](../../../apps/site/src/styles/starlight.css) share the mark and Paper colors. Reuse the UI and mono font variables. |
| Product UI | Use existing `@smthrs/ui` components, [semantic tokens](../../../packages/smithers/ui/ui-css/src/tokens.ts) and [shared geometry](../../../packages/smithers/ui/ui-styleguide/src/themeTokens.ts). The spacing scale steps by 4px. Controls start at 6px corners and cards at 10px. Follow the surrounding component. |
| Smithers Factory | Keep the [stacked sheets and punched cards](../../../apps/factory-site/plates.mjs) with the [Factory palette and Newsreader](../../../apps/factory-site/factory.css). These belong to Factory. |

## Make marketing material

Start from the shared sources, so a new page, deck or video matches the published ones.

| Material | Command or source |
| --- | --- |
| Link preview | Edit `cards` in [marketing.mjs](../../../packages/smithers/ui/design/marketing.mjs) and run `node apps/site/scripts/render-og.mjs`. |
| Slide or one-off card | `node apps/site/scripts/render-og.mjs --cover slide light "Title" "Subtitle" cover.png`. Use `social` for 1200 × 630 and `dark` for dark. |
| Demo video or code slide | Use the [demo harness](../../../demos/README.md). It embeds the mark, Paper colors and Geist from [brand.ts](../../../demos/harness/brand.ts). |
| Standalone HTML | Embed `brandFontFaces`, `brandMark` and `paperDeclarations` from the same file. |

Take product claims from the live page. Leave recorded evidence and published
demos as they were. Keep private decks out of this repository. Follow
[the design README](../../../packages/smithers/ui/design/README.md#link-previews-slides-and-videos)
for sizes and page metadata.

## Polish without changing the message

For a styling request, preserve copy, data, link targets, prompts, accessible names and
interactions. Fix awkward wrapping with measure, gaps and breakpoints. Align edges across
sections, leave space around focus rings, and keep the inside radius smaller than the
outside radius. Compare short and long states of interactive examples. A selection
should change the result without moving the next section.

When writing is requested, use the product's own terms and describe the action and result.
For CI, distinguish a predicted pass from the result of required checks. Keep measured
claims tied to their sample and source. Preserve the user's chosen headlines.

Check narrow and wide screens, both color schemes and keyboard navigation. Inspect the
actual result alongside the original at the same width. For CI, follow the
[site build and browser tests](../../../apps/ci-site/README.md) and regenerate the checked-in
splash page. For CSS-only work, compare the generated HTML outside the style block.

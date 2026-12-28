---
title: One brand across the product sites and marketing material
status: done
area: design
owner: Claude marketing brand
updated: 2026-12-28
links: [../../../../packages/smithers/ui/design/README.md, ../../../../.agents/skills/smithers-design/SKILL.md]
---

The CI, Factory, Bazel, Flows, Agent, Agents, Cloud, Open Source, Brand and Dub
pages share Double Take, the Paper colors and a link-preview card per product.
Slides, demo captions, code walkthroughs and the Release Review Studio render
from the same sources. The design tests compare every card, page and slide with
the approved artwork.

Existing demo recordings keep their old frames until the next recording.

A second pass on December 28 fixed what the first one missed. It reaches each
site with that site's next release.

- The app opened on the old beige and green before Paper loaded. Its first paint,
  buttons, toolbar color and install manifest now use Paper.
- The Agent site serves Geist and drops Georgia from its headline.
- Geist Mono joined `--` and `//...` into one shape on Agent, Bazel, the homepage
  and docs diagrams. Commands now show every character.
- The public product pages tint the toolbar in both color schemes and give iOS an
  opaque home screen icon.
- Bazel's first preview image shows the current card, and its code blocks scroll
  from the keyboard.
- The Smithers FS page takes its toolbar colors, icon and prompt color from the CI
  shell. It has no address yet, so it has no preview card.
- Docs diagrams use Paper colors when GitHub shows them without the site's styles.

`packages/smithers/ui/design/surfaces.test.mjs` checks each copied color against
the source.

The first pass is live on all sites, checked at 390 and 1440 px in light and dark. Dub landed in
`smithersai/dangerouslyusebrowser` as `c8e39702`.

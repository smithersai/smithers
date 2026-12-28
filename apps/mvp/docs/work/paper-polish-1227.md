---
title: Polish the Smithers product family across screen sizes
status: done
area: design
owner: Codex
updated: 2026-12-27
links: [../../../../packages/smithers/ui/design/README.md]
---

Check the homepage, CI, Flows, Factory, docs and Bazel guide in both themes.
Keep controls readable, preserve keyboard access and respect reduced motion.

Flows keeps action names visible at laptop widths and previews the starter
steps with the editor's block colors. Load the two local typefaces before
a sample run to keep the trace stable. Factory's local and public stage
strips share styling. The explorer follows system changes until the reader
chooses a theme. It keeps the focused control and open panels in place.

Checked responsive layouts, accessible names, keyboard navigation, theme
switching, documentation search and sample execution in Chromium.

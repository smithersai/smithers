---
"@smthrs/cli": patch
"smthrs": patch
---

`smthrs tui --print` no longer describes the terminal's custom views to the model. A print run has no screen to show them on, and their description was about a quarter of the opening prompt, so a run starts sooner, most of all on a local model.

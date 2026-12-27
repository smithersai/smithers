---
title: Preserve local heads and clarify combined lookup counts
owner: Codex
area: sdk
status: done
updated: 2026-12-27
links: [../../../../packages/smithers/flows/step-cache/docs/guides/observe-cache-outcomes.md]
---

A bounded read could discard a local head even when the tier could not import the shared result. The composition now preserves that head while continuing to check for a concurrent expired exact recording.

In-memory SQL tests with a virtual clock cover both paths. Four counter examples verify that the metrics count each local read, including age and provenance rechecks.

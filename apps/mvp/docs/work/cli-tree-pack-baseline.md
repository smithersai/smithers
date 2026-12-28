---
title: Record the internal directory pack declarations
status: done
area: build
owner: codex-dx
updated: 2026-12-27
links:
  - https://github.com/smithersai/smithers/commit/bc42e1c18b69ee9bb842e39954504c485f7307f1
---

The build CLI now groups wide directory outputs into bounded packs.
A clean release declaration build added only `internal/TreePacks.d.ts`.
It declares the file limit, packing, validation and unpacking functions.
The package continues to block the `./internal/*` export path. The
existing output store declarations and all export maps are unchanged.

The package compiler produced the same canonical hash independently.
Removing that single entry from the regenerated baseline recovers all
54 preceding package records. The release check still compares the
entire baseline, including declarations for internal modules.

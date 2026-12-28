---
title: Track the reviewed terminal CLI declarations
status: done
area: build
owner: codex-dx
updated: 2026-12-27
links:
  - https://github.com/smithersai/smithers/commit/40a331006fd291f19f09ae70dd30fa56a3902fa1
---

The CLI gained an internal command registrar, a helper that prevents a
second response on stdout and the optional record flag. The package
export map is unchanged. Removing the reviewed additions and restoring
the preceding module description reproduces both prior declaration
hashes. No existing signature or module was removed.

A clean declaration build matched all 54 public packages. The release
tests cover altered files, added and removed files, the order of export
conditions and truncation of the diagnostic list. Reverting the three
baseline entries in a scratch copy showed all three affected paths.

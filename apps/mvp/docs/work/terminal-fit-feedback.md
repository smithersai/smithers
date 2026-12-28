---
title: Show terminal startup failures and report the first size
owner: Codex
area: sdk
status: done
updated: 2026-12-27
links: [../../../../packages/smithers/ui/README.md]
---

The terminal shows an alert and clears partial output if the emulator cannot open. The first successful fit reports dimensions before ready, even without a resize observer. In a Cloudflare Sandbox all four new regressions failed on the old adapter and all 15 terminal tests passed with the fix. Type checks passed and the emitted declarations differ only in the resize callback documentation.

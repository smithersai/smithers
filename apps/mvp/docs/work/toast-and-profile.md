---
title: Keep toast shortcuts reachable and profile empty states accurate
owner: Codex
area: sdk
status: done
updated: 2026-12-28
links: [../../../../packages/smithers/ui/README.md]
---

Alt+T and arrow keys reach toasts with keyboard shortcuts and no button. Passive notices keep their existing behavior. The profile waits for settled results before showing an empty state and respects positive counts. Three cases failed against the original components. All 28 focused tests, strict TypeScript and a declaration comparison passed in Cloudflare.

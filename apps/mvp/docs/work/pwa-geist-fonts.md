---
title: Keep the app's two typefaces available offline
status: done
area: app
owner: portfolio-quality-b855
updated: 2026-12-30
links:
  - apps/mvp/vite.config.ts
  - apps/mvp/src/pwa.build.test.ts
  - packages/smithers/ui/design/type.css
---

The shared stylesheet loads Geist and Geist Mono. The service worker still looked for Inter. A first visit without monospace text could leave the offline cache without the font needed to read code.

The shell now precaches both variable fonts. The production build test checks the two emitted filenames against the generated worker. Run `pnpm exec vitest run src/pwa.build.test.ts` from `apps/mvp` to check a new build.

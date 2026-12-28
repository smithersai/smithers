---
title: Rebuild the site when shared styles or fonts change
owner: Claude
area: app
status: done
updated: 2026-12-27
links: [../../../../apps/site/README.md]
---

The cached site build omitted four files it bundles from outside `apps/site`: `type.css`, `identity.css` and the two Geist fonts. An edit to any of them could reuse a stale build. They are now declared inputs. In a Cloudflare Sandbox the extended `buildInputsTest` failed on the old declaration and passed on the new one, and the regenerated target index passed its drift check.

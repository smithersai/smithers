---
title: Distinguish Make variable assignments from check targets
owner: Codex
area: sdk
status: done
updated: 2026-12-27
links: [../../../../.smithers/flows/coding/README.md]
---

Check discovery now skips Make variable assignments so a build variable cannot hide a Go build. Single- and double-colon rules still win. Python checks record the first available marker, including pytest.ini when it stands alone.

Cloudflare reproduced four failures on the previous code. All eight tests passed on Node and Bun. VibeLang, TypeScript, declaration comparison and dprint passed.

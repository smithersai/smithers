---
title: Close a native window when setup fails
status: done
area: sdk
owner: Codex
updated: 2026-12-27
links: []
---

The library catalog lists `BunDesktop.layer` in `@smthrs/platform-bun`.
If navigation setup fails, the host now attempts to close the rejected window
before returning `DesktopUnavailable`. A retry gets its own window. Only a
configured window registers a finalizer with the layer.

The regression failed on the original source because the close count was zero
before retry. Four focused tests passed in a Cloudflare Sandbox, including the
desktop fuzz case and a close that throws. The tests inject faulty native
bindings to observe ordering without starting a browser. VibeLang and TypeScript
checks and dprint passed for the focused fixture. The full native suite was
outside this check.

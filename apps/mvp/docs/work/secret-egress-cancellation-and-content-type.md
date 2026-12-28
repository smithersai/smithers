---
title: Count cancelled secret egress and keep explicit content types
owner: Claude
area: sdk
status: done
updated: 2026-12-28
links: [../../../../packages/smithers/flows/secrets/docs/README.md]
---

A request interrupted while the vault, the audit or the host is still pending now settles once as `cancelled`, without a status. Before, it left no log line and no count. An explicit `Content-Type` survives a body set before it, and scrubbed text keeps a leading byte order mark. The docs list every `Egress` export and say when a client must provide `layerRawContent`. New tests failed on the old source and passed with the fix at 100% coverage in a Cloudflare Sandbox. Two items stay open: forwarding a known upload length needs a test per host adapter, and repeated `Set-Cookie` headers need a new `Answer` shape.

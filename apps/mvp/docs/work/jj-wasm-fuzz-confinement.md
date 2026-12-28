---
title: Keep the jj-wasm fuzz test out of real repositories
owner: Claude
area: sdk
status: done
updated: 2026-12-27
links: [../../../../packages/smithers/flows/jj-wasm/AGENTS.md]
---

The ABI fuzz test used `/tmp` as a repository root, so it could write to a real repository there. Its requests now stay in a temporary directory, and the test asserts that nothing is created. In a Cloudflare Sandbox the old test added two operations to a decoy `/tmp` repository and the new one added none. Two source comments point at the current package paths.

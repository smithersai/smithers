---
title: Terminal-first app completion
status: in-progress
area: app
owner: Codex
updated: 2026-11-29
links: ["../../../../apps/sh/README.md", "../../../../docs/architecture/citc-virtual-monorepo.md"]
---

Will asked to trace the running terminal-first app and work through it to completion. Start with what a person sees when they open a repository.

## Repository open and fork

The browser and CLI use the sandbox API. The app records sandbox ownership, driver permissions, forks, quotas, and changesets in its hub. The CitC Hub separately records file contents, commits, refs, and the exact commit mounted in each sandbox. Opening a repository creates or reuses the app sandbox. The CitC bridge can seed a README and link the sandbox to a snapshot. Forks inherit that snapshot.

A signed-in end-to-end check exercised repo open, fork, container command execution, a kernel FUSE mount, and a temporary file write/read/remove through the mount. A separate API check accounted for an empty checkout: the parent sandbox was pinned to a tree with zero entries, while the current Hub ref had one seeded README. The child reproduced its parent's tree. A successful write through the mount therefore proves filesystem I/O but says nothing about whether the repository's source was imported.

## Draft recovery

On 2026-11-29 a production check wrote a unique file through the FUSE mount on a disposable fork and ran `sfs flush`. An independent signed-in HTTP client fetched the sandbox snapshot, checked the path and SHA-256 in its overlay, and read back the exact bytes from Hub. The pinned base commit was identical before and after the flush.

The check gracefully stopped that fork's daemon, waited for the old mount to disappear, and started the shipped boot helper with a fresh mount point and previously absent cache and overlay directories. The new FUSE mount returned the same file hash. The check removed the file, flushed again, verified its absence from the durable overlay, and stopped the fork. This covers process replacement with fresh local storage inside one container. Whole-container eviction and abrupt failure before a flush are separate cases.

## Remaining acceptance work

The release brief calls for repository hosting requests to go to a team-reviewed waitlist. The existing waitlist records deduplicated submissions in Postgres. Before the terminal route change, a POST with an empty body object reached the general sign-in gate for a visitor and returned route-not-found for a signed-in person. The terminal service now has forwarding code for the existing endpoint. Verify the deployed route, the explicit request control, and the server-side hosting decision separately. The personal Projects roster, workspace existence and waitlist position each answer a different question from hosting approval.

The local browser regression in `apps/sh/e2e/repository-navigation.spec.ts` signs in and visits a fresh repository URL with no prior add. Both inventories went from zero to one on first navigation and stayed at one on reload. The test records its expected failure at the inventory assertions so a repaired first visit is visible as an unexpected pass.

- Implement the [explicit repository add](../decisions/0178-explicit-repository-add.md). The terminal UI currently calls sandbox open on navigation; its server can provision a sandbox and seed the CitC Hub. Verify an unadded URL is side-effect-free across all entry points. Then verify a known file at the admitted revision and the pinned revision on reopen.
- Verify draft recovery through whole-container eviction and abrupt failure before an explicit flush.
- Verify a stateful terminal session across commands and reconnects. The current Worker buffers input up to a newline, executes a command in the container, and broadcasts output.
- Trace a sandbox commit through the CitC ref, the app's changeset record, and any intended GitHub publication. The app currently maintains separate records for these operations.

The live checks also exercised authenticated session lookup, main-sandbox drive refusal for a non-maintainer, fork cleanup, and MCP tool discovery. Full collaborative terminal, command-line attachment, changeset publication, and crash-recovery acceptance remain open.

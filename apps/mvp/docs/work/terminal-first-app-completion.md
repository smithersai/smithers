---
title: Terminal-first app completion
status: in-progress
area: app
owner: Codex
updated: 2026-11-30
links: ["../../../../apps/sh/README.md", "../../../../docs/architecture/citc-virtual-monorepo.md"]
---

Will asked to trace the running terminal-first app and work through it to completion. Start with what a person sees when they open a repository.

## Repository open and fork

The browser and CLI use the sandbox API. The app records sandbox ownership, driver permissions, forks, quotas, and changesets in its hub. The CitC Hub separately records file contents, commits, refs, and the exact commit mounted in each sandbox. In the November 29 production build, opening a repository created or reused the app sandbox. The CitC bridge could seed a README and link the sandbox to a snapshot. The tested fork inherited its parent’s snapshot.

A signed-in end-to-end check exercised repo open, fork, container command execution, a kernel FUSE mount, and a temporary file write/read/remove through the mount. A separate API check accounted for an empty checkout: the parent sandbox was pinned to a tree with zero entries, while the current Hub ref had one seeded README. The child reproduced its parent's tree. A successful write through the mount therefore proves filesystem I/O but says nothing about whether the repository's source was imported.

## Draft recovery

On 2026-11-29 a production check wrote a unique file through the FUSE mount on a disposable fork and ran `sfs flush`. An independent signed-in HTTP client fetched the sandbox snapshot, checked the path and SHA-256 in its overlay, and read back the exact bytes from Hub. The pinned base commit was identical before and after the flush.

The check gracefully stopped that fork's daemon, waited for the old mount to disappear, and started the shipped boot helper with a fresh mount point and previously absent cache and overlay directories. The new FUSE mount returned the same file hash. The check removed the file, flushed again, verified its absence from the durable overlay, and stopped the fork. This covers process replacement with fresh local storage inside one container. Whole-container eviction and abrupt failure before a flush are separate cases.

## Remaining acceptance work

The release brief calls for repository hosting requests to go to a team-reviewed waitlist. The existing waitlist records deduplicated submissions in Postgres. Before the terminal route change, a POST with an empty body object reached the general sign-in gate for a visitor and returned route-not-found for a signed-in person. The terminal service now has forwarding code for the existing endpoint. Verify the deployed route, the explicit request control, and the server-side hosting decision separately. The personal Projects roster, workspace existence and waitlist position each answer a different question from hosting approval.

The original navigation regression observed a new sandbox and Hub record after the first visit. The repaired Chromium case signs in, opens an approved fixture, navigates to an unadded repository, reloads and compares both inventories. It also checks that the new page starts no sandbox request or terminal socket.

On November 30 a separate local Chromium run used the real hosted waitlist handler and an isolated Postgres schema. A signed-out visit and reload recorded zero submissions. Pressing the request button twice from separate fresh browser contexts returned the same position and produced exactly one row. Admission remained false after each receipt. On a disposable local server the actual CLI attach command exited with status 1 and the MCP open tool returned an error for an unadded repository. Both the sandbox inventory and the Hub repository inventory remained empty. After review fixes the terminal suite passed 75 checks and the local Chromium suite passed nine, with two production cases and the separate database fixture skipped by the default browser run. The local checks cover an authorized operator adding a public repo, trusted ownership of existing shared storage, and a guest forking the exact pinned commit after the default branch moved.

- Verify the production hosting list with a team member before rollout, then repeat the unadded and approved navigation checks on the deployed revision. Verify a known GitHub file and the pinned source revision on reopen.
- Verify container storage identity across driver/viewer changes and existing containers at rollout. Review of the November 29 Worker found an attachment could change the identity later selected for container storage. The review did not establish production misuse.
- Verify draft recovery through whole-container eviction and abrupt failure before an explicit flush.
- Verify a stateful terminal session across commands and reconnects. The current Worker buffers input up to a newline, executes a command in the container, and broadcasts output.
- Trace a sandbox commit through the CitC ref, the app's changeset record, and any intended GitHub publication. The app currently maintains separate records for these operations.

The live checks also exercised authenticated session lookup, main-sandbox drive refusal for a non-maintainer, fork cleanup, and MCP tool discovery. Full collaborative terminal, command-line attachment, changeset publication, and crash-recovery acceptance remain open.

---
title: Restore generator directory attributes by handle on Windows
status: done
area: build
owner: codex-dx
updated: 2027-01-01
links:
  - packages/smithers-ffi/src/atomic_windows_handle.rs
  - packages/smithers-ffi/src/atomic_windows_fs.rs
  - packages/smithers/build/targets/src/Compose.ts
---

Keep the directory handle and exact identity through mode restoration. Fail
closed on a replacement and preserve the backup if restoration fails.

The Windows helper opens the directory under a pinned parent with attribute
access and reparse processing disabled. It compares the full volume and
file ID from the original descriptor. A different directory, a regular file
or a link must be refused. Older helpers reject the distinct chmodDirectory
operation. A failed restoration keeps the backup.

The four filesystem modules and their tests passed cargo check for the
Windows MSVC target with Rust 1.98.0. The native Windows tests still need
a Windows runner. On macOS, 17 generator failure tests and three focused
protocol and identity checks passed. Both packages passed test typechecking
and source linting. Focused coverage alone did not clear package thresholds.

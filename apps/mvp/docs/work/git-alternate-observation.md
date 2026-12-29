---
title: Track what Git setup reads from the alternate object store
status: done
area: build
owner: codex-dx
updated: 2026-12-28
links:
  - packages/smithers/build/build-cli/src/internal/ObservedReads.ts
---

Git 2.56.1 checks both the machine's own object store and its alternate.
An unrelated commit added two loose object directories to the alternate.
That changed its link count from 12 to 14 and invalidated the hook
installer even though the configuration was unchanged.

Track the setup probe separately for verified Git commands. Retain
the directory identity and mode checks. An ordinary status request,
opening the directory, listing it or reading an object still has its
own observation. The regression checks both orders of concurrent reads
and removal of the directory.

Run the ObservedReads tests and the hook restoration case of
`test/MachineExecution.test.ts` with the native recorder and Git 2.56.1.

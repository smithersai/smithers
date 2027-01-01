---
title: Keep signed factory reads independent of job startup
status: done
owner: codex-dx
area: build
updated: 2027-01-01
links:
  - packages/ci/src/api/LocalHost.ts
  - packages/ci/src/api/LocalSigning.ts
  - packages/ci/test/integration/FactoryEndToEnd.test.ts
  - packages/ci/test/api/LocalHost.test.ts
  - packages/ci/test/stage7/Trust.test.ts
---

The factory must establish its signing identity when the line opens.
Loading the build runner, execution flows and observation adapters belongs
to job startup. Verify both behaviors together and check the release surface.

An initial status request loaded LocalRuntime and Observation via the
signing helper. LocalSigning now owns the same key creation and validation
logic. The runtime still exports the helper. A new test interleaves a
second writer immediately before the first hard link. It checks that both
read the winner's identity and that the loser removes its temporary file.
Other cases cover rejected links and an unreadable existing key.

The CLI regression failed before the change. Both a first status request
and a reopened line now load the signing module without loading job execution
or observation. The real checkout completed in 98.344 seconds under its
existing 120-second deadline.

The release review compared 20 changed and three new declaration files.
No declaration or export map entry was removed. The new signing and proof
interfaces and optional attempt history are documented in the changelog.
The new required signer and duration arguments belong to internal modules.
The rebuilt baseline matched all 54 packages.

On macOS, all 82 cases across the local host, factory end-to-end, proof
and trust suites passed, as did 38 build evidence cases. Type checks, source
lint and formatting passed. These focused Vitest commands still report the
package-wide coverage shortfall when run without the rest of the suite.
After adding the four publication cases, all 32 local host and trust cases
passed. LocalSigning covered 19 of 19 lines, 3 of 3 functions, 21 of 21
statements and 11 of 11 branches.

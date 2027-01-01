---
title: Run workspace rollback and registration checks with a native JJ fixture
status: done
owner: codex-dx
area: build
updated: 2027-01-01
links:
  - https://github.com/smithersai/smithers/actions/runs/53175439579/job/164666865936
  - packages/smithers/flows/jj/test/NodeJjWorkspace.test.ts
  - packages/smithers/flows/jj/test/NodeJjLifetime.test.ts
  - packages/smithers/flows/jj/test/NodeJjRegistrationFence.test.ts
  - packages/smithers/flows/jj/test/WasiPreview1.test.ts
---

Run the real workspace operations and fail or pause only the requested
command. Check an absolute link in the guest namespace independently of
the host's ability to create symbolic links.

The workspace and cancellation suites now compile native test executables
with the same helper as the lock tests. This brings eleven tests to Windows.
The registration cases still hold a command before it can change a workspace.
The pin cases retain their original delays, deadlines and failure messages.
Cancellation now verifies the recorded PID before checking for survivors.

A portable WASI backend supplies one intermediate link. Both possible
destinations exist. A real file must appear only at the guest root's target.
The existing real symlink tests remain in place.

On macOS 538 tests passed across 37 files, with 100% statements, branches,
functions and lines. The two existing skips require Linux process metadata
or a missing JJ installation on CI. Type checking and formatting passed.
The Windows coverage verdict still requires the native runner.

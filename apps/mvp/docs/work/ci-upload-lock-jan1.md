---
title: Exercise staged uploads with a real lock in the Windows test guest
status: done
owner: codex-dx
area: build
updated: 2027-01-01
links:
  - https://github.com/smithersai/smithers/actions/runs/53175439579/job/164666866020
  - packages/smithers/build/infra/worker/test/sandbox-service.test.ts
---

The guest needs a file lock to issue an upload incarnation. Keep the
service's refusal on missing locks and exercise real exclusion in the
local shell used by the SDK fixture.

The guest searches native commands first. Only the SDK test fixture
provides the two lockf forms the protocol uses, via Perl flock and a
descriptor inherited by the executed shell. A second process must see
a busy lock. After release it acquires the same inode and returns the
command's own exit code. The production service and protocol are unchanged.

A guest path without either command reproduced the Windows failure on
macOS. Adding just the fixture command allowed the same staged upload
and readback to complete. All 908 infrastructure tests passed with 100%
on each coverage metric. Test type checking passed. Verify the native
Git Bash execution and descriptor inheritance on the Windows runner.

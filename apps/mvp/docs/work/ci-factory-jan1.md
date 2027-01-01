---
title: Repair factory and cross-platform CI on the January 1 revision
status: done
owner: codex-dx
area: build
updated: 2027-01-01
links:
  - https://github.com/smithersai/smithers/actions/runs/53137378301
  - https://github.com/smithersai/smithers/actions/runs/53137378332
  - https://github.com/smithersai/smithers/actions/runs/53137378309
---

Reproduce the Linux factory, generated input, release and conformance
failures. Check each Windows shard independently, keeping the same
assertions, host coverage, permissions and deadlines.

## Build inputs and cache cleanup

Regenerated the target index from the workspace declarations and checked
that it retained all existing file inputs. Cold runs use a dedicated Go
cache directory. Quarantine refusal now preserves the key, HTTP status
and original diagnostic as a tagged failure. The 43 focused build tests
and tracked hygiene check passed on macOS.

## Shell and process fixtures

Keep shell source independent of the host temp path. The cancellation
tests run sh inside their scratch directory. The process tree tests
query native Windows process IDs and parent IDs and verify the grandchild
before and after the kill. The benchmark fixture round-trips CR, LF,
quotes and empty arguments through Bash on every platform.

On the Pro, the 27 shell cases, five process reaping cases and benchmark
path checks passed. Native Windows execution remains a separate CI gate.

## Process and Git adapters

All three direct launches called out by the containment check now use
the host spawner or the build CLI's contained process runner. The guard
still uses a separate descriptor and rejects incomplete handshakes.
Tests exercise interruption, cleanup, missing binaries, binary-safe
stream decoding, bounded workspace discovery and the original errors.
Git uses the shared upkeep policy, and a factory revert sets its author
even on a worker with no Git profile.

The two package type checks, all 48 containment cases, the 25 build
CLI cases and the 63 focused adapter and contract cases passed on the
Pro. A follow-up run passed 34 cases including the new spawner defect
and trap checks. Focused runs do not cover the rest of each package.

## CLI exit codes and cache deployment

The original Linux CLI shard passed all 703 active tests but covered
only 92.41% of the factory CLI branches. The 13 focused CLI tests now
cover every statement, branch, function and line of FactoryCli.ts.
They check proof identity and temperature, live events, nonempty pages,
an unborn checkout, and the error returned to an MCP caller.

The cache test now applies every SQL migration in filename order and
checks the hosting instructions against those files. All five hosting
tests passed on the Pro with a fresh Postgres database and Bun service.

## Release surface

Compared the factory revision with its predecessor. Both new entrypoints
have explicit import and require targets. The release build added 86
declaration files across three packages and removed none. The changes to
the predictive helpers preserve the prior names through re-exports.
The changelog calls out the two new required members for custom build
sessions and the schema 3 migration. The full declaration baseline
check passed for all 54 public packages on the Pro, including the
concurrent Blood counter changes. The export, reachability, script,
typecheck input and site link checks passed all 81 cases.

## Coding host discovery

The configured delegate test exceeded its five-second deadline while
scanning unrelated workflows. It now derives the discovery roots from
every requested flow name. A separate full scan found the same 12 names
and execution digests, in order. The checks for refused entries, counts,
delegate identity and digests still run. Three Bun runs took 1.2–1.9
seconds each for that case. Both tests also passed on Node.

These results describe the focused fixes above. The full platform
matrix, including Windows directory restoration and replay, still
needs independent verification.

The adapter lint caught a missing blank line after the ChildIO module
comment. The declaration diff adds only the module description and
`@since` tag. The reviewed digest for that one file now matches the
release build. All 54 package baselines and the changed source lint pass.

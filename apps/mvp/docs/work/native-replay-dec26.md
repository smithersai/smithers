# Replay scheduling and release checks

Replay and warm-start tests used to occupy two files. Five files now share the existing native Vitest worker pool. Smithers groups these files into coverage batches. Native-only fixtures stay in the native inputs so edits leave unrelated test parts reusable. Run testPartsIsolation.test.ts and inspect the testNative plan to check the boundaries.

For a focused comparison, run the Replay and Warm files from packages/ci with vitest.part-native.config.ts, maxConcurrency 1 and coverage off. The original pair used two workers on macOS and a limit of three on Linux. The revised set used a limit of three on both. The same 64 cases passed in each run. Wall times went from 248 to 169 seconds on macOS and 227 to 153 seconds on Linux. These are single observations on a shared machine with changing cache state. Hosted CI still enforces its coverage thresholds.

The build CLI tests use a fixture package whose manifest disappears and real process liveness checks. Go cache cleanup checks wait for the detached directory removal to finish. Run the Go cache tests with Go installed as a regular user and include EffectResolutionContract and NoModuleMocks.

The declaration baseline changes one fingerprint. ManifestInspection in internal/TsDeclarationManifest now narrows the rejection reason on failure. Restoring the previous interface in the emitted declaration reproduces the old fingerprint. The internal export remains blocked and all other declaration hashes and export maps are unchanged.

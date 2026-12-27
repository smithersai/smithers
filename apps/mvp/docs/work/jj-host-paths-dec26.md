# Jujutsu paths in cross-platform tests

The operation restore test needs a sibling of the temporary repository. Splitting on a slash preserved a whole Windows drive path in the sibling name. Use the host basename to keep the sibling under the same temporary parent.

BrowserJj accepts paths in its browser filesystem. Mount the temporary directory with rootedSyncFs and give BrowserJj absolute paths within that mount. Keep the symlinks and file writes on the actual host.

Run the entire flows/jj Vitest suite with jj and the shipped WASM available. Use a temporary filesystem that preserves subsecond timestamps and Unicode spelling. On a Mac with an HFS Plus temporary volume, four timestamp checks and one Unicode check failed. On APFS the same run passed all 37 files, with 518 tests passed and two skipped. Verify on Windows as well.

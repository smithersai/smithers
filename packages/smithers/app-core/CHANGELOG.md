# @smthrs/app-core

## [Unreleased]

### Fixed

- Live queries skip unrelated changes and identical writes when resuming from a cursor.
- GUI subscriptions can share a callback and unsubscribe independently. A listener that throws no longer stops updates for other listeners.
- Restored engines account for retained receipts when assigning new output references.
- Unknown CLI commands report `not_found` even when given payload flags.

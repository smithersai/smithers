# @smthrs/errors

## [Unreleased]

### Added

- `readSmithersErrorCode` returns the checked code without requiring a second
  read of a foreign error. Import it from `@smthrs/errors` or
  `@smthrs/errors/SmithersError`.

### Fixed

- Error classification now checks required fields before reading optional
  details. The handling example reads the error code once, and the retry
  guide reconciles uncertain deliveries before repeating a write.
- `hasSmithersErrorShape` now narrows to `SmithersErrorShape`. Foreign errors
  can lack `_tag` and `toJSON()`, and their optional `details` can be any
  non-array object. Use `isSmithersError` for the local class API.
- `isSmithersError` returns `false` when a proxy throws during prototype lookup.

- A missing or non-string `summary` from an untyped caller no longer makes the
  constructor throw a `TypeError` that hides the failure being reported.
  `undefined` and `null` give an empty summary; other values become strings.

### Changed

- **Breaking, since 1.0.0-rc.18.** `_tag` is an enumerable own property, so
  `Object.keys`, `toJSON` and `JSON.stringify` include it. Update snapshots and
  strict decoders of the serialized error. `name` now comes from the prototype
  and is no longer an own property.
- **Breaking, since 1.0.0-rc.18.** The constructor no longer throws a
  `TypeError` for a code outside `SmithersErrorCode`. Check an untyped code with
  `isSmithersErrorCode` before constructing the error.
- Changed `ERROR_REFERENCE_URL` and the documentation suffix in every
  `SmithersError` message to link to the package-owned error code reference on
  GitHub instead of the removed website page.

### Removed

- **Breaking, since 1.0.0-rc.18.** Removed the `name` construction option and
  the class's tag type argument. A subclass sets its own `_tag` after
  `super(...)` and its prototype's `name`, as `docs/guides/raise-an-error.md`
  shows.
- **Breaking, since 1.0.0-rc.18.** Removed the unused codes
  `TELEGRAM_API_ERROR`, `TELEGRAM_INIT_DATA_INVALID` and `UNSUPPORTED`. Delete
  their branches. `isSmithersErrorCode` and `hasSmithersErrorShape` reject them,
  including on an error raised by an older copy of the package.

## [1.0.0-rc.0] - 2026-08-31

### Added

- Added `hasSmithersErrorShape` for structural refinement across duplicate
  package instances, with validation against the documented code vocabulary.
- Added package-owned documentation generated into
  `docs/pages/reference/errors.md`.

### Changed

- Trimmed the Smithers 0.x registry from 180 codes to the five codes the
  `@smthrs/integrations` trees raise under orchestrator ruling A1 (R-34) in
  the release policy.
- Closed the `SmithersErrorCode` union over the keys of
  `smithersErrorDefinitions`.
- Copy and freeze the top-level `details` record at construction, and freeze
  the definition and known-code tables. Nested detail values remain shared by
  reference and are not deep-frozen.
- Strip the documentation URL suffix from `summary`, match it only as a suffix
  instead of a substring, tolerate trailing and inter-suffix whitespace, and
  skip it when the summary is blank.
- Omit `cause` as an own property when the caller supplies no cause or passes
  `cause: undefined`.
- Renamed `knownSmithersErrorCodes` to `smithersErrorCodes` and
  `isKnownSmithersErrorCode` to `isSmithersErrorCode`.
- `hasSmithersErrorShape` now rejects a `details` value that is not a non-null
  object, and rejects an array. A `Date`, a `Map`, or a class instance passes.
- Install `name` as a non-enumerable own property and install `details` as an
  own property only when the caller supplies one, so logs no longer print
  `details: undefined`.

### Removed

- Removed the `KnownSmithersErrorCode` alias. `SmithersErrorCode` is now the
  derived type.
- Removed `getSmithersErrorDocsUrl`; use `ERROR_REFERENCE_URL`.
- Removed the constant `category` field from `SmithersErrorDefinition`.
- Removed the unused `effect` and `@effect/vitest` devDependencies.

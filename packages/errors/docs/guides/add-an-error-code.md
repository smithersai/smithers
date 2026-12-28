---
title: "Add an error code"
description: "The procedure for adding a code: decide whether it belongs here at all, add the row, update the tests and the reference page, then verify."
sidebar:
  order: 4
---

The vocabulary is closed, so a new code exists only once this package's
source carries it. This guide is for a contributor to Smithers or to a fork of
it. Adding a code changes a vocabulary other packages branch on, so the first
step is deciding not to.

## Decide whether the code belongs here

Add a code only when an integration adapter in
[`@smthrs/integrations`](/api/integrations) raises it. That is the entire
membership rule.

If the failure belongs to any other package, state it as a `Schema.TaggedError`
class on the effect that can fail. That is the convention everywhere else in
Smithers, and it gives you a checked failure channel instead of a string a
caller has to look up.
[The closed code vocabulary](../concepts/error-codes.md) has the reasoning.

If an existing code already fits, use it. A failure that a caller handles the
same way as `INVALID_INPUT` does not need a code of its own; it needs a better
summary and, where there is a field to name, a `details` key.

## Add the row

`smithersErrorDefinitions` in [`src/ErrorCode.ts`](../../src/ErrorCode.ts) is
the runtime source of truth. Add one row:

```ts
export const smithersErrorDefinitions = {
  // ...
  YOUR_CODE: {
    when: "The condition that raises it, in one sentence a caller can act on.",
    details: "The shape of the details record, or omit the field when there is none."
  }
} as const satisfies Record<string, SmithersErrorDefinition>
```

`SmithersErrorCode` and `smithersErrorCodes` are both derived from the keys, so
the type and the runtime list update themselves. No other source file changes.

Write `when` as the condition, not as the fix. The fix belongs in the reference
page, where there is room for it.

## Update the tests

Three tests in [`SmithersError.test.ts`](../../test/SmithersError.test.ts) pin
the vocabulary:

- One asserts the code list in declaration order and the exact type union,
  and fails until you update both expectations.
- Two walk the table and require a non-empty `when` on every row, and a
  non-empty `details` string on every row that declares one. A row you filled
  in passes both without an edit.

Pin the new row's exact text next to the assertions for `INVALID_INPUT` and
`INTEGRATION_ERROR`.

## Update the quickstart example and its tests

In [`examples/quickstart.vibe`](../../examples/quickstart.vibe), add a
`when` arm for the new code to `describeCode`. Its `match` has no `default`,
so the compiler checks that every code has a description.

In [`test/quickstart.test.vibe`](../../test/quickstart.test.vibe), add the
description to the expected list in declaration order. Update the expected
length of `codeMeanings()` and check the new entry.

## Update the documentation

The code lists and examples are hand-maintained; update every occurrence:

- [Error code reference](../reference/error-codes.md): add a summary row and a
  section with the meaning, current construction sites, the `details` each attaches, and
  what the caller should do.
- [Overview](../README.md): add the code to its list and change the count.
- [The closed code vocabulary](../concepts/error-codes.md): change the count.
- The [package README](../../README.md), which is what npm renders: add a row
  to its code table.
- [API reference](../api.md) and [installation](../installation.md): update
  the union, definition table, and printed code list.
- [Quickstart](../quickstart.md) and [failure handling](./handle-a-failure.md):
  add a case to each exhaustive switch. Copy the updated VibeLang example
  into the quickstart so the code block matches `examples/quickstart.vibe` exactly.

Each page on this site carries an "Edit this page" link to its source file on
GitHub.

Describe the new code for callers under `[Unreleased]` in the
[changelog](../../CHANGELOG.md), and add a changeset in `.changeset/`. npm ships
the changelog but not the changesets.

The reference section is the one that earns its length. A caller who has caught
your code needs to know which call produced it and what to do next, and
`when` alone cannot carry that.

## Verify

The repository is a pnpm workspace. From `packages/errors` in a clone of
[smithersai/smithers](https://github.com/smithersai/smithers):

```bash
pnpm test
pnpm check
pnpm lint
```

Two generated files outside the package also change. `docs/api.md` is copied to
the documentation site, and `SmithersErrorCode` is part of the recorded public
declarations. From the repository root, regenerate both and commit them:

```bash
pnpm docs:sync
pnpm docs:check
node .smithers/flows/release/check-api-baseline.mjs --build-declarations --update
```

Review the baseline diff before you commit it. Only the `@smthrs/errors` entry
should change, unless another package's declarations use the union.

Then update every caller. A closed union means an exhaustive `switch` over
`error.code` becomes a type error the moment your row lands, which is the
friction the closed vocabulary is for.

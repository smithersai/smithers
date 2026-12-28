# @smthrs/rpc

`LocalApp` defines harness, repository, file, and target records. `HarnessSchema` bounds each account email and label to `ACCOUNT_MAX_LENGTH` (256) characters. `LocalLsp` defines code intelligence.

`Uphill.decodeFeedBody` reads native Uphill reports and Smithers CI Lighthouse category IDs in bare reports and feed envelopes. It preserves the envelope’s commit and provenance. A history point or `objectUrl` it can't read is dropped; the report stays. `undefined` means the document can't be read, not that none exists: `Uphill.readFeedBody` names the failing values, so a publisher can refuse a report before it replaces a good one. `Uphill.buildFeedIndex` and `Uphill.decodeFeedIndex` define the lightweight visibility-partitioned index documents (`uphill-index` and `uphill-index-maintainers`) that point to on-demand `uphill/untrusted-*` previews and `uphill/history`.

Shared product contracts for the local host, browser, and server. Import them from the root, where each module is a namespace: `import { LocalApp, TargetGraph } from "@smthrs/rpc"`. The root reaches no `node:` or `bun:` built-in. One module stays off it: `FormInstructions.ts`, whose `FORM_INSTRUCTION_FIELDS` is part of `UiInstruction`. The subpaths in `package.json` resolve because existing files import them; new code uses the root, and nothing else in `src/` can be imported.

`FileRead.parseFileReadArgs` accepts line and column anchors only from `1` through `Number.MAX_SAFE_INTEGER`, refusing zero and unsafe integers before a File card is built.

`FileRead` and `FileList` card IDs retain their readable `repository-path@revision` form, escaping `%` and repository `-` / path `@` delimiters so names cannot collide. `LocalLsp` validates definition paths with the request's repository-relative path rule, and diagnostic responses require `items` and `total` to be null together. `Refusal` accepts only positive finite explicit retry seconds, rounded up, and attributes a missing response to the client unless an origin is stated. `Refusal.faultOfStatus` and `ConfiguredModel.modelFailureFault` both read 408, 425 and 429 as `wait`.

## Route ownership

Each route family in this package has one home module, and this package declares a route constant only there. An app that serves its own routes declares them itself. Add a route to the module its family names; a new family gets a row here first. `test/RouteOwnership.test.ts` holds every `/api/` constant, including those nested in arrays and plain objects, to this table. Every family must own at least one route constant in its named module.

| Family                               | Module        |
| ------------------------------------ | ------------- |
| `/api/repos/{owner}/{repo}/mythical` | `Mythical.ts` |

`TodoCommands.TodoNewInputSchema` declares TODO creation: place `before` a TODO or append. Without `cardId`, `todo.new` opens a Draft; with its `cardId`, it commits that Draft and requires confirmation. The exported card fixtures bind Edit instructions to Draft creation and Commit to the Draft it names.
`CardAction.BranchAddToStackInputSchema` declares scratch adoption with trimmed, nonempty text and either `after` or `before`, using `TodoCommands.TodoPlacementSchema`.
Historical billing cards retain their plan and entitlement decoders inside `Cards`.

These are public product contracts even while the package is private. Preserve wire fields and route strings when changing implementation details. All exported declarations carry descriptions, `@since`, and `@category`.

`UserFailure` keeps registered copy, tags and actions, while `failureDetail` returns `[REDACTED]` for every thrown value. A collapsed details control does not make exception text safe to disclose.

`ConfiguredModel.modelStateFieldsOf` keeps a recorded object with any invalid field name whole in one JSON `state` field, preserving all its keys. `ModelAnswerSchema` validates every supplied choice probability, including entries for undeclared options. `DocsPages.readDocsPage` accepts `page#anchor` and returns the complete page.

`ConfiguredModel.ModelExtraBodySchema` refuses a field named for a credential at any depth: `authToken`, `refresh_token`, `cookie`, `jwt` and similar names. Token counts and tokenizer settings such as `max_tokens` and `eos_token` stay valid.

Run `pnpm run check`, `pnpm run lint`, and `pnpm run test` here. Sources use the standard NodeNext configuration with unchecked indexed access enabled; an array or dictionary lookup must handle absence. Tests live in `test/` and run under Vitest, matching the other packages. `IndexAccess.types.ts` pins the compiler contract.

# @smthrs/app-core API Reference

`@smthrs/app-core` exposes one principal-bound core catalog of flows and queries and generates four clients from it: MCP, CLI, SDK, and headless GUI.

## Core

- `Core.SmithersCore`: Effect service tag for the core catalog (`catalog`, `submit`, `read`, `changes`).
- `Core.layer`: Provides `Core.SmithersCore` for the supplied engine and door evidence.
- `Core.CoreError`: Typed refusal with a `Core.Reason` such as `not_found` or `invalid_payload`.

Pass the cursor from `read(query)` to `changes(query, cursor)`. The cursor tracks the journal position. The stream catches up if the collection or requested key changed, then emits only when the visible rows change.

When restoring an in-memory engine, `Core.make` starts from the highest of `initialJournalSeq` and the retained receipt sequences. Restored rows use that position as their last change.

## Principal

- `Principal.Credentials`: Mints opaque `Principal` values strictly from adapter `DoorEvidence`.
- `Principal.Act`: Delegate actor kind (`"agent" | "app" | "flow"`). Only person-door evidence mints the person.

## CauseReceipt

- `CauseReceipt.Ref`: Output reference schema.
- `CauseReceipt.CauseReceipt`: Immutable provenance receipt (`runId`, `nodeId`, `attempt`, `journalSeq`, `planRef`, `promptHash`).

## Client Adapters

- `McpAdapter`: JSON-RPC 2.0 MCP server (`initialize`, `tools/list`, `tools/call`) with `protocolVersion`.
- `CliAdapter`: Command descriptors, typed flags, argv executor, and agent skill emitter. Unknown commands return `not_found` (exit 1) even with payload flags. Invalid flags on known commands return a usage error (exit 2).
- `SdkAdapter`: Effect service and Promise/`AsyncIterable` facade (`catalog`, `call`, `read`, `changes`).
- `GuiAdapter`: Headless `{ queries, actions, hostStrip }` contract matching `@smthrs/plugin`. Each live subscription has an independent disposer. If a listener throws, the other listeners still receive updates.

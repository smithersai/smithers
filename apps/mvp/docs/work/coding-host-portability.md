---
title: Run a coding host without a source checkout
area: flows
status: done
owner: codex-dx
updated: 2026-12-28
links:
  - ../../../../.smithers/flows/coding/build.mjs
  - ../../../../.smithers/flows/test/coding-host-policy.test.ts
  - ../../../../packages/smithers/scripts/tui-zembed-wasm.mjs
---

The coding host must be a single file. Two dependencies used to look for
files beside it. The JSONC parser went through an indirect CommonJS require
and the cell runtime opened a WebAssembly file on disk.

Use the installed parser's ESM entry. Resolve the cell module from the
harness, validate its header and embed its bytes before calculating the
artifact digest and enforcing the 128 MiB limit. Compile it on first use
and share the result across concurrent calls. A supplied module wins.

Run the acceptance with an empty repository under Node and Bun. It must
find the built-in triage prompt, run the scripted cell and return the
expected answer. The prompt has read access and may write only the report. The
module tests also verify that an unbundled import stays unavailable.

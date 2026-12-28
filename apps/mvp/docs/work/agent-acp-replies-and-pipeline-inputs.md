---
title: Settle malformed ACP replies and allow in-place pipeline inputs
status: done
area: sdk
owner: Codex
updated: 2026-12-27
links: [../../../../packages/smithers/agent/README.md]
---

The ACP client treats null metadata and model lists as absent. A malformed
reply with a matching numeric ID fails only that request, so another call
can still finish. The guide explains how an update handler can fork a
steering request while the reader continues to process replies.

A pipeline job can now read and write the same file. It still rejects a
dependency on a sibling feature's output.

Five tests failed before the fixes. Sixteen focused tests passed using
in-memory transports, the model policy and real pipeline construction.
The scoped type and formatting checks passed. The process-based ACP cases
and full package suite were outside this check.

---
title: Preserve agent failure records when a callback cannot be displayed
status: done
area: sdk
owner: Codex
updated: 2026-12-27
links: [../../../../packages/smithers/agent/test/FailureJson.test.ts]
---

When a failure is a function whose `toString` throws, the agent now records
a fallback message identifying the value as a function. Previously the
exception escaped the failure mapper and could interrupt recording.

The regression reproduced the exception. All 11 serializer cases passed
after the fix, along with focused type and formatting checks. The emitted
declaration is unchanged.

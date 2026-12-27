---
title: List the run-store counters and explain the progress clock
status: done
area: sdk
owner: Codex
updated: 2026-12-27
links: [../../../../packages/smithers/flows/run-store/README.md]
---

The package overview now describes all five counters and their attributes.
The execution revision guide explains how a database clock correction affects
journal progress. The migration sequence and runtime behavior are unchanged.

In an isolated Cloudflare Sandbox, the new check failed on the old overview.
All 13 documentation tests passed after the update. The focused TypeScript
check and formatting checks passed. Database behavior was outside this check.

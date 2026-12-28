---
title: Keep completed Burndown landings visible
status: done
area: sdk
owner: Codex
updated: 2026-12-28
links: [../../../../packages/smithers/flows/patterns/docs/burndown.md]
---

A successful landing keeps its status if rendering the detail fails. The
release callback gets the diagnostic, and any release error stays visible
alongside it. Without a landing callback, a rendering error still fails the
item. Each round now starts at most one landing worker per selected item.

Four cases failed before the change. All 24 focused round tests passed in
Cloudflare, including empty and single-item backlogs at the largest safe
limit. Source and test type checks, formatting and the updated API excerpts
in both site copies passed. This check excluded engine and replay suites.

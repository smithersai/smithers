---
title: Distinguish divergent appends and verify plan store triggers
owner: Codex
area: sdk
status: done
updated: 2026-12-27
links: [../../../../packages/smithers/flows/plan-store/docs/README.md]
---

At the expected generation, refused appends identify a different flow, base
or running prefix. The store still reports `constraint` and leaves all three
tables unchanged. Recording the same nodes under a different flow returns a
conflict.

Checked the SQL update statements against the node and edge triggers and
against trigger-free copies in isolated in-memory SQLite databases. The
quickstart now lists the SQLite driver explicitly.

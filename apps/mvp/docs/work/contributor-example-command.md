---
title: Point contributors to the example verification workflow
status: done
area: docs
owner: Codex
updated: 2026-12-27
links: []
---

The root manifest has no `test:examples` script. The contributor guide now uses
the example verification flow and links to its prerequisites. Syncing the site
also refreshed the Observability and Plan references and the full LLM bundle.

Node 26.15.1 and pnpm 11.25.0 reproduced the missing script. The API health
fixture completed through the CLI. All 68 example, pack report, Markdown and
API reference tests passed. Both docs flows completed, including the checks
on 54 published package tarballs.

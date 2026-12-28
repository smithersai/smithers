---
title: Keyboard and touch navigation across Smithers products
status: done
area: frontend
owner: Codex
updated: 2026-12-27
links: [packages/smithers/ui/design/product-menu.js, apps/sh/e2e/products.spec.ts, apps/sh/e2e/directory.spec.ts, apps/bazel-site/paper.browser.mjs]
---

The shared product menu shows the current destination and supports arrow keys,
Home, End and Escape. Tab still visits native links in document order. Check
the phone inspector in Flows as well as the public pages when editing it.

Open Source filters the static table in the browser. Package matches reveal
their ancestors. A project-only match keeps its package tree available. Clear
or Escape restores the original expansions. With scripting disabled, readers
can still browse all packages and the notes on counts.

Bazel adds section links, named copy actions and manual selection if copying
fails. CI groups phone actions beneath the primary prompt. Cloud separates
invitation requests from local setup, Agents keeps sign-in beside the account
status, and Docs provides larger touch controls and visible keyboard focus.

For nested search results, parent projects become compact links. The 320 by
640 browser check verifies that the matching npm link fits in the viewport
and that Escape restores the original table columns.

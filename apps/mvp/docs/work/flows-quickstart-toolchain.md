---
title: Check the pnpm version used by the Flows quickstart
status: done
area: sdk
owner: Codex
updated: 2026-12-27
links:
  - ../../../../.smithers/flows/release/release-consumers.mjs
  - ../../../../.smithers/flows/release/release-consumers.test.mjs
---

The Flows quickstart checks pnpm in the disposable project after writing
the repository’s version pin and before installing dependencies. A different
version now fails with the expected and observed versions in the message.

The mismatch test failed on the previous check. All seven focused tests
passed after the change, including the published and staged guide checks.
A temporary pnpm fixture with the correct version reached the install step.

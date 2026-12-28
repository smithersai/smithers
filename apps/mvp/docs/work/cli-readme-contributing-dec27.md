---
title: Document the conversation flow module and correct the contributor guide
status: done
area: docs
owner: claude-dx
updated: 2026-12-27
links:
  - ../../../../packages/smithers/README.md#subpath-only-modules
  - ../../../../CONTRIBUTING.md#cutting-a-release
  - ../../../../.smithers/flows/release/release-resume.md
---

The CLI README omitted the exported `commands/ConversationPromote` module,
so the existing export map test failed. The list now includes it and says
that accepting a draft requires its exact digest.

The README credited a retired runner with supplying the PostgreSQL test
database. The declared CLI test target starts that service itself.

The contributor guide told maintainers to land a release through an
upstream pull request. It now follows the release procedure. Verified
source lands on append-only `main` with jj before the tag is pushed.
A prerelease can publish while its separate gates lane is red, so the
guide asks for both lanes to be inspected.

The quickstart documents `smthrs -c` and `smthrs -r`, which the command
guard rejected although both ship. The guard now accepts one lone session
flag, using the names in the checked help for `smthrs code`. It still rejects
other bare flags, two flags together and a flag followed by a path.

Both documents pass the fast-check copy scan. No threshold or existing
assertion changed.

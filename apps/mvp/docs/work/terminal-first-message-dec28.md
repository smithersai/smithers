---
title: Keep the first message through setup
status: done
area: terminal
owner: codex-pi-revisit
updated: 2026-12-28
links: [../features/terminal-flows.md, ../decisions/terminal-flow-drafts.md, ../../../../packages/smithers/docs/terminal-install.md]
---

## Installed terminal

The installer supplies the Effect version used to build the published CLI.
A different version could pass the startup checks and fail before the
first model request. Rerunning the installer replaces the old dependency
selection. From a source checkout, run
`node packages/smithers/scripts/smoke-terminal.mjs ~/.smthrs/bin/smthrs`
to check the installed client against a local model fixture. The installed command also preserves a request to continue
or choose a conversation across sign-in.

## Source terminal

Pressing Enter opens a terminal without a model. A first message opens
setup and returns as an editable draft. The terminal tests cover the
conversation, draft, login command and the first approved edit.

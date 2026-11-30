---
title: Script debugger proof of concept (scripts over MCP, Effect UI debugger)
status: in-progress
area: debugger
owner: claude-fable
updated: 2026-11-29
links:
  - apps/debugger/README.md
  - apps/mvp/docs/decisions/0004-agent-ui-codemode-and-rendering.md
---

Library catalog: flows as commands for a shell, HTTP and MCP (`@smthrs/fs`), durable workflow (`@smthrs/flow`, `@smthrs/plan`), run flows in a Node program (`@smthrs/platform-node`), run records (`@smthrs/engine-store` `RunInspection`), theme tokens (`@smthrs/ui-styleguide`). The view is `@effect/ui`, as in `apps/sh`.

Will commissioned a local proof of concept (2026-11-29): an agent writes Smithers scripts in VibeLang over MCP, saves, reopens and runs them on the durable engine, manages script-backed skills, and a switch shows an Effect UI debugger for the same runs. It lives in `apps/debugger`, apart from `apps/mvp`; nothing is deployed.

Built: the command catalog (16 flows projected by `Incur.createCli`), revision snapshots, runs on `NodeRuntime.layerHost` over SQLite, frames from `RunInspection`, the UI with step into and out, and recovery of a run after `SIGKILL`. `@smthrs/fs` gained a fix: a flow with no payload fields now projects as a command.

Receipts: `apps/debugger` `pnpm test` passes; the end-to-end file drives the official MCP client over HTTP and stdio and Chromium on the served UI.

Open for Will: (1) scripts run in the debugger's process behind source checks and the host capability guard, which are not a sandbox; `SandboxedFlow` is the next step before any untrusted use. (2) Commands answer directly instead of running as durable flow steps, a departure from DUR-1 that the README records. The work belongs in the core as a plugin once the plugin interface is ruled (PLUGIN-2).

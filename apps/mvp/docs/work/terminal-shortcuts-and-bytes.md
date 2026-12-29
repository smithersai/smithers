---
title: Restore the branch terminal shortcut and UTF-8 byte counts
status: done
area: terminal
owner: Codex
updated: 2026-12-29
links: [../features/branch-workspace.md#the-terminal, ../observability.md#browser]
---

The branch panel routes the shortcut from `@smthrs/terminal-frame` through
the page’s chat action. A read-only terminal still suppresses shell input.
The browser measures typed input in UTF-8 bytes and records output size
before transferring the buffer. Input counts bytes offered to the
`@smthrs/platform-browser` socket, which drops input without write access.

Chromium exercised the panel, composer and frame against a loopback terminal
socket. With and without Shift, Ctrl+K and ⌘K each toggled chat once and
sent no input. The browser counted 12 output bytes and 7 typed bytes for
the writable case. This check used local collections and a loopback socket.

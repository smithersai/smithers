---
title: Keep terminal edits and the visible cursor together
status: done
area: sh
owner: portfolio-quality-b855
updated: 2026-12-30
links:
  - apps/sh/src/protocol/TerminalInput.ts
  - apps/sh/src/ui/TerminalMount.ts
  - apps/sh/test/TerminalInput.test.ts
  - apps/sh/test/TerminalSurface.test.ts
  - apps/sh/test/TerminalReconnectBrowser.test.ts
---

An interrupted arrow key could swallow Ctrl-C and submit the cancelled draft on
Enter. Control keys now terminate incomplete escape sequences. Only an adjacent
CRLF counts as one submission, even when it arrives across two writes.

The pipe editor moves and erases one grapheme at a time. It keeps the existing
ASCII redraw and saves the insertion point before rendering a suffix with tabs
or non-ASCII text. The renderer knows the cell widths. The DOM fallback shows
the driver a caret and decodes the same controls during replay and live output.
This still uses a single terminal row. Repainting input that wraps onto another
row requires the row origin and terminal dimensions.

From `apps/sh`, run `pnpm exec vitest run test/TerminalInput.test.ts test/TerminalSurface.test.ts test/TerminalSessionJourneys.test.ts test/TerminalReconnectUi.test.ts test/TerminalReconnectBrowser.test.ts`.
The last test needs Chromium. It drives a real shell, checks the caret during
insertion, releases control and reconnects to the same session.

The broader shell suite also checks input split across reads. A combining mark
already on the right could move the insertion point early and change the final
command. Continuous text now keeps its logical insertion position. Painting,
movement and deletion use the visible grapheme boundary. A large insertion
still redraws once per read. The screen test compares every completed row,
the active row, cursor and submitted commands across chunkings. The exact
control sequences for tabbed tails are checked separately.

Run `pnpm exec vitest run test/ShellCore.test.ts test/ShellCore.fuzz.test.ts test/TerminalInput.test.ts`
to exercise these cases, then `pnpm test` for the full shell suite.

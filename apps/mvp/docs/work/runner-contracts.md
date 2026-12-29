---
title: Check production fixture ownership before launching a browser journey
status: done
area: build
owner: codex-dx
updated: 2026-12-28
links:
  - apps/mvp/e2e/resources.ts
---

Declare locks for eight added journeys and drop two departed names.
The registration test compares the declarations to the complete spec
directory. Lint the source map too. JavaScript replaces a duplicate key
before discovery can see the lost lock.

The MVP infrastructure job checks deployment planning, load fixtures,
browser capabilities and lock ordering with local inputs. Install
Chromium and WebKit before running the fixtures. Start the inference
admission child with the VibeLang loader so that it reaches the refusal
under test. Leave paid model access disabled.

Run `pnpm run test:production-runner`, `pnpm run test:deploy` and
`pnpm lint` in the app. The workflow includes the command to check the
load harness from the repository root.

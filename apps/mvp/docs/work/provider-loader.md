---
title: Load the provider worker in the Node test command
status: done
area: testing
owner: portfolio-quality-b855
updated: 2026-12-30
links:
  - .smithers/flows/test/provider-runtime.test.ts
  - .smithers/flows/test/provider-runtime-worker.ts
---

The Node child now registers VibeLang directly. Bun keeps its existing preload. This allows the provider test to run without an inherited loader. The 85-second worker deadline and the 90-second test deadline are unchanged.

From `.smithers/flows`, use Node 26.15.1 and Bun 1.4.5 with the workspace dependencies installed.

```sh
env -u NODE_OPTIONS node --import vibelang/register --test test/provider-runtime.test.ts
```

Both runtimes must stream two events, rebuild the client, avoid following the redirect and close their scopes.

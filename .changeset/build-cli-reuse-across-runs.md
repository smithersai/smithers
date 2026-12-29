---
"@smthrs/build-cli": minor
"@smthrs/build": minor
---

Reuse recorded steps that nothing changed for. A step is now answered:

- at another commit or run when a tool it loaded only went through the whole environment, as `debug`, esbuild and Vite do, and nothing it read names a GitHub run variable
- at another commit when Vitest read the commit SHA for its job summary
- after it listed the directories above its checkout, where builds put machines and the job's keeper
- after it looked at the status of a file pnpm linked to its store, whether the install was answered or put back from its archive

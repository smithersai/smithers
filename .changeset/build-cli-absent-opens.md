---
"@smthrs/build-cli": patch
"@smthrs/build": patch
---

Answer a step of a CI job that makes and removes a scratch file of its own. pnpm 12 opens a lock in the temporary directory with `O_CREAT` in every command, and other tools make scratch files the same way. Such an open succeeds whether or not a file was there, so where an earlier step had used the name, or had left no record of what it wrote, the step ran again at every commit. `smthrs-observe` now writes whether anything was at the name as the open began. A build trusts it for a step that is alone on its job's machine.

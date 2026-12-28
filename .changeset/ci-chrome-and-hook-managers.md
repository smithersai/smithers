---
"smithers-ci": patch
"@smthrs/build-cli": patch
---

Chrome starts in a job. A job's temporary directory had a path too long for the socket Chrome keeps there, so Chrome
ended at start and Cypress reported that it could not connect to the Chrome DevTools Protocol. The path is shorter now.

`smithers-ci` replays a repository whose install sets up Lefthook or pre-commit. Replay refused pushes with a global
`core.hooksPath`, which those tools do not install beside. In a bubblewrap jail it now refuses every push by rewriting
its address, `--no-verify` included, and leaves the hooks to the repository.

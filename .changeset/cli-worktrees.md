---
"@smthrs/cli": minor
---

`smthrs worktrees create|list|status|diff|clean|gc` gives each branch or agent its own folder without another copy of the repository. Files are shared through APFS clones, reflinks or an overlay mount, and copied where none of these work.

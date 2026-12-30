---
"@smthrs/agent": patch
"@smthrs/cli": patch
---

Honor inclusive startLine and endLine bounds on workspace reads. Reject incomplete, reversed or conflicting bounds before reading the file.

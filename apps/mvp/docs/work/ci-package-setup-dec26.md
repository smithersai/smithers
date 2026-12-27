---
title: Bound package download stalls and reuse fresh runner indexes
status: done
area: ci
owner: release-evidence-dec26
updated: 2026-12-26
links:
  - packages/smithers/build/targets/src/GithubCiGen.ts
  - packages/smithers/build/targets/test/GithubCiGen.test.ts
---

The Linux system package step now reports index refresh time separately
from package installation time. When the job also needs PostgreSQL, it
uses those fresh indexes to install postgresql-common. A database-only job
still refreshes first. PostgreSQL repository setup and the major version
check run as before.

Each generated APT invocation retries idle HTTP and HTTPS connections
after 15 seconds, with up to three retries. This does not impose a
15-second limit on unpacking packages or running their install scripts.

On a disposable Debian 13 arm64 VM, the generated steps installed all
seven workspace packages and PostgreSQL 18.7. A temporary cluster served
a version query. With the first response from a local package mirror
delayed by 35 seconds, APT fetched the verified package on its second
request in 15.04 seconds with the rendered options and 30.05 seconds with
the defaults. Hosted runner performance still needs a separate reading.

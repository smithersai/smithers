---
title: Check CI coverage of the coding factory and site suites
status: done
area: build
owner: codex-dx
updated: 2026-12-28
links:
  - packages/repo-targets/contracts/test-reach.test.mjs
---

A package can have a green canary while its main tests never run.
Compare individual tracked files with required workflow commands. Check
the generated job, local Cloud runner, release gates and receipt names
together. Keep a finite list of cases the static check cannot verify.

The new jobs select 22 factory and automation targets and 12 site,
app and fuzz targets. Replacing one target or removing the two-job
concurrency bound fails preflight. The release plan also requires the
maintainer queue, documentation content and built-page cases.

Run `pnpm exec smthrs test '//packages/repo-targets:testScriptWiring'`
to check the file inventory. The list records each path the static
check could not trace. It includes indirectly run suites and tests
that still need their own hosted environment. A file on the list
has no implied passing result.

The Linux runs passed the 25 wiring cases, 126 release checks, 31
receipt checks, 61 Cloud cases and 590 repository conformance tests.
The factory targets were exercised in groups, with both crash and
competing resume checks passing inside the file-tree target.

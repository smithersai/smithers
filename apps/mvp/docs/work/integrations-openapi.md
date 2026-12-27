---
title: Resolve OpenAPI parameters and serialize selected operations
status: done
area: sdk
owner: Codex
updated: 2026-12-27
links: [../../../../packages/smithers/agent/integrations/README.md]
---

OpenAPI discovery skips path extensions, resolves local path items and
checks flow names after selection. Operation IDs must still be unique.
Parameter schemas and array items resolve local component references.
Host headers satisfy matching required parameters. Query arrays follow
the declared style and explode setting.

Bindings ignore connections for providers outside the catalog. Two
connections for one catalog provider still fail.

Eight new regressions failed on the original source. All 23 selected
tests passed using local fixtures, including the URL passed to the
injected HTTP client. Formatting and production and focused test type
checks passed. The full database and live provider suites were outside
this pass.

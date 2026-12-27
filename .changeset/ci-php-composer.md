---
"smithers-ci": patch
---

Smithers CI preserves explicit `tools: composer` and `coverage: none`
requests from `shivammathur/setup-php@v2`. The inventory exposes these
options as `phpComposer` and `phpCoverageNone` when requested. Matrix
legs and target keys distinguish environments that use different options.

Generated workflows also carry explicit `actions/cache` entries between
fresh runners in a separate bounded archive.

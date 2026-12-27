---
"smithers-ci": patch
---

Smithers CI now preserves an explicit `use-cache: false` from
`mlugg/setup-zig` in the generated workflow, even when the compiler
version comes from `build.zig.zon`. If several jobs share one setup and a
job opts out, the shared setup disables caching. The inventory can now
include the optional `disableZigCache` flag on that job's toolchain.

---
"@smthrs/build-cli": minor
---

A target that runs again now says which input changed, for every rule whose result is reused: `runs again: src/money.ts changed`. A `--results-file` row carries the same reason in `notReused`. Before, only an observed `Shell` target gave one. Keys and stored results are unchanged. See [Why a target ran again](https://github.com/smithersai/smithers/blob/main/packages/smithers/build/docs/workspace/caching.md#why-a-target-ran-again).

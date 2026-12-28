---
"smithers-ci": patch
---

Separate job parity from verified cache reuse in offline comparisons. Require a matching warm target hit before reporting timing deltas. Add optional checks for a planted regression and recovery, using the target keys and verdicts now included in check JSON.

---
"@smthrs/effect-tanstack-db": minor
---

`Migrations.registry` takes `generation`, which gives earlier declarations an epoch of their own when they are deployed
again, so a device prepares for a rollback. Epochs without one don't change.

- Renames chain, and one that ends at an undeclared mutation or in a circle throws `InvalidDeclaration`.
- `OutboxDeclaration.retiredPayloads` retires a payload, which the lock could not record before.
- The lock keeps a renamed mutation's earlier names until they are retired, so `check` reports a dropped rename.
- `retired` and `unstamped` refuse a version that isn't a whole number.

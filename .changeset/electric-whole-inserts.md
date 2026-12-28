---
"@smthrs/effect-electric": minor
---

An Electric collection refuses an inserted row that lacks a column its schema requires.

- Such an insert stops the shape before its offset is taken. Declare a column that may be absent with
  `Schema.optionalKey`.
- A check on the whole struct applies to optimistic writes only, as before. The docs now say so.
- `awaitTxId` and `awaitMatch` wait at most 2,147,483,647 ms. A longer timeout used to fail at once.

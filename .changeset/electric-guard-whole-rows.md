---
"@smthrs/effect-electric": minor
---

A shape with `rowAccess` is requested with `replica=full`, so the guard judges whole rows.

Electric's default sends only an update's changed columns, and a guard read `undefined` for the rest.
`row.private !== "t"` let a denied row's new text through, and `row.owner === "me"` dropped an allowed row's update for
good. This changes the shape's definition: each device fetches a guarded shape again once.

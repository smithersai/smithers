---
"@smthrs/cli": minor
---

`smthrs runs export <directory>` and `smthrs runs import <directory>` move a
project's unfinished runs to another machine:

```sh
smthrs runs export ./runs-export     # first machine
smthrs runs import ./runs-export     # clean checkout on the second machine
smthrs runs resume <run-id>
```

Finished steps are replayed from their recorded results. An export refuses while
a process still drives a run. An import clears the owners recorded on the first
machine, so a run parked there no longer waits for a process the second machine
cannot see.

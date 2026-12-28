---
"@smthrs/cli": patch
---

The one-command terminal installer reads a lockfile, so npm no longer looks up
each package. A clean install takes about half the time, and two people who
install the same release get the same packages.

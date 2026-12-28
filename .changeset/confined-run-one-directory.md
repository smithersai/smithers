---
"@smthrs/targets": patch
---

A confined Linux target that declares more than 256 files starts faster. Its files are copied into one private directory instead of being mounted one by one, because the cost of each mount grows with the number already made. For a package that declares 1,658 files, sandbox setup falls from about 5 seconds to 0.2 seconds. If the copy fails, for example because the disk is full, the run falls back to one mount for each file.

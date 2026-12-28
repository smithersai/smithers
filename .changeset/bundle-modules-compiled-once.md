---
"@smthrs/cli": patch
---

An installed `smthrs` starts 20% to 25% faster after its first run. Node's compile cache now holds the code of every bundled module, which each start compiled again before. On a 4-vCPU Linux machine a cached `smthrs --help` takes 0.99 s instead of 1.31 s, and `smthrs query` gains the same. The first start after an install takes about 0.2 s longer, a start uses about 70 MB more memory, and the full CLI's cache takes 30 MB instead of 7 MB.

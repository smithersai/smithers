---
"@smthrs/build-cli": patch
"@smthrs/build": patch
---

Put back what an answered step left in less time. The archive of the workspace and the archive of the machine's home and temporary directory are unpacked at once, and the list of what the step left is read meanwhile. If either archive cannot be unpacked, the step runs in their place, as before.

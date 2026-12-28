---
"@smthrs/build-cli": patch
---

Hold a step to a file it asked about with a slash at the end of its path. `[ -d src/a/ ]` answers "not a directory" where `src/a` is a file. The record then said the file was missing, though the step read it next, and a commit that removed the file was answered from the earlier run.

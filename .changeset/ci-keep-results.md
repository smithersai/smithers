---
"@smthrs/targets": minor
---

`GithubCiGen` jobs take `keepResults: true`. The job then starts from the results of the last push to the default branch, so a target whose inputs did not change is not run again. Pull requests read these results and cannot write them.

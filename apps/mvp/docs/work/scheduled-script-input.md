---
title: Include the census script in the scheduled build
status: done
area: build
owner: Codex b855
updated: 2026-12-29
links:
  - https://github.com/smithersai/smithers/actions/runs/52492992374/job/162401238663
---

The guide now declares the census script as a build input. On Linux with
bubblewrap the old example failed before it reached the script. All three
guide tests passed with the declaration, including the check for the
script’s own output in the occurrence log.

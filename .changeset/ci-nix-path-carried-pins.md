---
"smithers-ci": patch
---

The generated workflow keeps each job's own setup action pin and literal settings when they differ between jobs.
Changing a carried setup also changes the target's cache key.

The Cachix Nix installer can now receive a literal `nix_path` for a nixpkgs channel or GitHub archive. The generated
targets get `NIX_PATH` on that job. Local replay leaves jobs requiring the installer to the original workflow.

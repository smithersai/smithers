---
title: Verify a pinned WSL installer before provisioning Ubuntu
status: done
area: build
owner: codex-dx
updated: 2026-12-28
links:
  - .github/workflows/windows-confinement.yml
  - .github/scripts/windows-confinement.test.mjs
---

The [Windows runner](https://github.com/smithersai/smithers/actions/runs/52428748479/job/162182661273)
received HTTP 403 during WSL update discovery. Download Microsoft's
[3.0.5 x64 installer](https://github.com/microsoft/WSL/releases/tag/3.0.5)
directly and check the release digest before starting Windows Installer.
On upgrades change the release URL and SHA-256 together. Fail on a
download error, digest mismatch or unsuccessful installer exit.

The PowerShell parser accepted the full provisioning step. The 13 contract
cases include a real file with changed bytes and the existing WSL1
rejections. An independent download matched the release digest. Only
the Windows job exercises installation, the Ubuntu kernel and the
confinement suite.

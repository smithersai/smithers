---
title: Local-first Tevm games
status: blocked
area: Tevm
owner: Codex
updated: 2026-11-30
links:
  - https://github.com/evmts/tevm-games
  - https://games.tevm.sh/
  - https://github.com/evmts/tevm-games/releases/tag/v0.1.0
---

The arcade lives in the separate sibling repository `../tevm-games`. VibeLang powers the application, Zig compiles deterministic game rules to WASM, and raylib renders the browser boards. The browser, hub and SP1 guest share wasmi. Base holds the lobby and fees. Claude Fable designed the protocol and implemented its components.

The wallet-first arcade is live at games.tevm.sh, with twenty Base utilities and two offline practice games. Browser checks on the custom domain covered wallet onboarding, block lookup, local Tevm replay, USDC QR sharing and the Mac download. The deployed Groth16 gateway accepted the SP1 game proof on a read-only Base call. Paid seats and wallet funding are deferred at Will’s request.

The Apple silicon download is Developer ID signed. Its published SHA-256 is `947cf6c3d66f6cb08f6b681edd73bbb483af8f6998fa32a167ce074c5f500f0a`. The Apple notary service returned HTTP 403 because the team agreement requires renewal. The Account Holder for team 4QU7J75P89 must review the agreement before a notarized Mac archive can ship.

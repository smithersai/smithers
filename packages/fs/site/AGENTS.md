# Grove web and native UI

The shipping web workspace at [grovefs.org/app/](https://grovefs.org/app/) is the source of truth for Grove product design and behavior, including Mac onboarding. The painted homepage at `/` introduces Grove. Use `/app/` to review the product.

Maintain two first-class interfaces. Use standard TypeScript for web development as the web code evolves. The current browser app uses JavaScript modules (`.mjs`) and CSS. Keep the native implementation in optimized Rust and GPUI over the Zig core. The browser has its own interface. Do not plan on sharing GPUI views through WebAssembly.

1. Start with the real browser workflow. Follow [the web README](README.md) to run the workspace, test desktop and mobile, and check the paired and unpaired states that apply.
2. Iterate, test, deploy and review the web experience first. Record the deployed commit, scenario, viewport sizes, screenshots, expected results and keyboard or pointer actions. Use only disposable data in evidence.
3. Hand the same scenario to the Grove native owner in `smithersai/hub` under `grove/desktop`. Compare screenshots at equivalent logical sizes. Verify layout, copy, controls, navigation, focus, interactions, empty states, errors and recovery. Record any observed differences. Never infer parity from shared code or similar branding.
4. Preserve native performance, OS integration, permissions and local-first behavior. Explain necessary platform differences explicitly. Browser tab storage, native persistent state and disk measurements have different scopes. Keep unrelated UI changes out of platform adaptations.

See [Storage and sharing](../docs/storage.md) for the CitC model and the limits of each implementation. Keep live tab figures, approved estimates and the measured example distinct.

## Product boundary

Web-first review covers shared productivity features. The multiplayer 3D Grove world is a planned native-only experience. Browser support is irrelevant to the game engine comparison. The website's existing painted canopy, water effects and guided chapters are web artwork. Do not add a browser game, a switch or a placeholder. No engine has been selected here.

## Local-first review for each feature

Start with the version that works on this device without an account, login, sync or a Grove relay. For every feature, document the mode, prerequisites, what leaves the device and why, offline behavior, and a reproducible check. Say what ships today and what is only planned. Explain network use before a person opts in. Distinguish Git hosting, Grove Cloud collaboration and sync, optional agent transport, and the agent's own model provider. None grants permission for the others. Never silently fall back to hosted services.

Give errors a recovery path. Describe the failed step, known cause, any work retained or affected, and a safe next action. Suppress superseded errors and private values. Exercise recovery and prove that retries preserve edits.

Use [the control library](CONTROLS.md) and [live gallery](https://grovefs.org/components/) for shared UI. Verify the working product at /app/ as well as isolated controls. Treat gallery data as examples only.

### Verify local and hosted pairing independently

Open /app/ in a fresh profile. Choosing **This computer** must create no hosted invitation and must never scan ports, store credentials, open a file or call GitHub. A user-supplied port and a comparison approved in that one top-level tab are required. Keep the local tool set limited to status, sections, captions, workspace navigation and disconnect. No repo estimate or filesystem bridge. The browser and helper must both enforce this scope. A local browser permission is independent of the temporary Grove grant. The agent's own access to tools and model providers is also separate.

Run local.spec.mjs with Bun and Chromium. It launches the standalone stdio server with real loopback WebSockets, denies external access, checks an unaffected second tab and verifies revocation. Run pairing.spec.mjs and pairing.browser.mjs against the local Worker for Grove Cloud. Never test by connecting to a user's open tab, reading their clipboard or using a real account. See [the mode matrix](README.md#local-first-checklist).

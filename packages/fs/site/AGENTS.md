# Grove web and native UI

The shipping web workspace at [grovefs.org/app/](https://grovefs.org/app/) is the source of truth for Grove product design and behavior, including Mac onboarding. The painted homepage at `/` introduces Grove. Use `/app/` to review the product.

Maintain two first-class interfaces. Use standard TypeScript for web development as the web code evolves. The current browser app uses JavaScript modules (`.mjs`) and CSS. Keep the native implementation in optimized Rust and GPUI over the Zig core. The browser has its own interface. Do not plan on sharing GPUI views through WebAssembly.

1. Start with the real browser workflow. Follow [the web README](README.md) to run the workspace, test desktop and mobile, and check the paired and unpaired states that apply.
2. Iterate, test, deploy and review the web experience first. Record the deployed commit, scenario, viewport sizes, screenshots, expected results and keyboard or pointer actions. Use only disposable data in evidence.
3. Hand the same scenario to the Grove native owner in `smithersai/hub` under `grove/desktop`. Compare screenshots at equivalent logical sizes. Verify layout, copy, controls, navigation, focus, interactions, empty states, errors and recovery. Record any observed differences. Never infer parity from shared code or similar branding.
4. Preserve native performance, OS integration, permissions and local-first behavior. Explain necessary platform differences explicitly. Browser tab storage, native persistent state and disk measurements have different scopes. Keep unrelated UI changes out of platform adaptations.

See [Storage and sharing](../docs/storage.md) for the CitC model and the limits of each implementation. Keep live tab figures, approved estimates and the measured example distinct.

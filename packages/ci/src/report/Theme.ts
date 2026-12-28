/**
 * Smithers Paper colors and CI layout tokens for the standalone report. Keep
 * this module free of assets, runtime imports and browser APIs. The design
 * package's `surfaces.test.mjs` compares the colors with the palette.
 *
 * @since 1.0.0
 */

/**
 * Renders the shared CSS variables under the supplied selector.
 *
 * @since 1.0.0
 * @private
 */
export const theme = (scope: string): string => `
${scope} {
  color-scheme: light dark;
  --sans: Geist, system-ui, sans-serif;
  --mono: GeistMono, "Geist Mono", ui-monospace, Menlo, monospace;
  --space-1: 4px; --space-2: 8px; --space-3: 12px; --space-4: 16px; --space-5: 20px; --space-6: 24px;
  --r-1: 6px; --r-2: 8px; --r-3: 12px; --r-full: 999px;
  --target: 44px;
  --paper: #ffffff; --surface: #ffffff; --wash: #f8f9fc;
  --ink: #181929; --muted: #595f72; --rule: #777e95; --line: #dcdfe8;
  --focus: #5243d8; --success: #067551; --bad: #b12842;
  --warning: #815100; --run: #6146ca; --ran: #335993;
  --shadow: #16283c14;
}
@media (prefers-color-scheme:dark) {
  ${scope} {
    --paper: #141521; --surface: #1b1c2b; --wash: #191a2b;
    --ink: #f5f4ff; --muted: #b4b6cb; --rule: #898eab; --line: #3c3e55;
    --focus: #b1bcff; --success: #68deb0; --bad: #ff90a0;
    --warning: #ffda72; --run: #c3aeff; --ran: #a2caff;
    --shadow: #0007;
  }
}
${scope} :focus-visible {
  outline: 3px solid var(--focus); outline-offset: var(--space-1)
}
`

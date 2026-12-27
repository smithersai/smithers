// Paper grounds, Patterns controls and CI result roles. No host dependencies.
const light = {
  paper: "#ffffff", surface: "#ffffff", wash: "#f8f9fc",
  ink: "#181929", muted: "#595f72", line: "#dcdfe8",
  rule: "#777e95", brand: "#4438bc", onBrand: "#ffffff",
  focus: "#5243d8", success: "#067551", warning: "#815100",
  danger: "#b12842", run: "#6146ca", ran: "#335993",
  signal: "#ffdc3d", onSignal: "#242032", gridDot: "#dcddec",
} as const;

export type PaperRole = keyof typeof light;
const dark = {
  paper: "#141521", surface: "#1b1c2b", wash: "#191a2b",
  ink: "#f5f4ff", muted: "#b4b6cb", line: "#3c3e55",
  rule: "#898eab", brand: "#bdb3ff", onBrand: "#181929",
  focus: "#b1bcff", success: "#68deb0", warning: "#ffda72",
  danger: "#ff90a0", run: "#c3aeff", ran: "#a2caff",
  signal: "#ffdc3d", onSignal: "#242032", gridDot: "#34354d",
} as const satisfies Record<PaperRole, string>;

export const paperTokens = {
  light, dark,
  common: {
    sans: "Geist, system-ui, sans-serif",
    mono: 'GeistMono, "Geist Mono", ui-monospace, monospace',
    space: "4px", control: "6px", card: "10px", target: "44px", grid: "24px",
  },
} as const;

export type PaperToken = PaperRole | keyof typeof paperTokens.common;
export const paperNames = Object.keys({ ...light, ...paperTokens.common }) as PaperToken[];
export const paperVars = Object.fromEntries(
  paperNames.map(key => [key, `var(--sm-${key})`]),
) as { readonly [K in PaperToken]: `var(--sm-${K})` };

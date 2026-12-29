import { tokens as t } from "./tokens.ts";

// The shadow disappears in forced colors. Keep the keyboard outline independent.
export const focusBorderAndShadow = `border-color:${t.ringBorder}; box-shadow:0 0 0 3px ${t.ring};`;
export const focusRing = `outline:2px solid ${t.ringBorder}; outline-offset:2px; ${focusBorderAndShadow}`;

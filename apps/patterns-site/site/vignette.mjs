// The welcome picture: a gantry sets the missing step into a flow.
// onboarding.css sets the scenery colors for each theme.
const ink = "#282540"

// A step with the same raised lip as a block on the canvas.
const block = (x, y, face, lip, glyph) => `<rect x="${x}" y="${y + 4}" width="84" height="40" rx="9" fill="${lip}"/>
  <rect x="${x}" y="${y}" width="84" height="40" rx="9" fill="${face}"/>
  <rect x="${x + 9}" y="${y + 8}" width="24" height="24" rx="6" fill="#fffef4"/>
  <path fill="none" stroke-width="2.2" d="${glyph}"/>
  <path fill="none" stroke-width="3" d="M${x + 42} ${y + 15}h31M${x + 42} ${y + 25}h20"/>`

const tree = (x, y) => `<path fill="var(--trunk)" d="M${x - 2} ${y}h4v9h-4Z"/>
  <path fill="var(--tree)" d="m${x} ${y - 34} 9 14h-4l8 12h-5l6 9h-28l6-9h-5l8-12h-4Z"/>`

const cloud = (x, y) => `<path fill="var(--cloud)" d="M${x} ${y}q-9-1-7-8 2-6 10-5 3-11 15-9 9 1 11 9 11-3 13 5 1 7-6 8Z"/>`

const rollers = Array.from({ length: 14 }, (_, i) => `<circle cx="${84 + i * 24}" cy="139" r="3.6"/>`).join("")

export const vignette = `<svg class="vignette" viewBox="0 0 480 170" preserveAspectRatio="xMidYMid slice" aria-hidden="true" stroke="${ink}" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round">
  <path fill="var(--sky)" stroke="none" d="M0 0h480v170H0Z"/>
  <path fill="none" stroke="var(--sun)" stroke-width="3" d="M42 10v5M42 61v5M14 38h5M65 38h5M22 18l4 4M58 54l4 4M62 18l-4 4M26 54l-4 4"/>
  <circle cx="42" cy="38" r="15" fill="var(--sun)"/>
  ${cloud(124, 66)}${cloud(420, 78)}
  <path fill="var(--hill)" d="M-4 126Q46 84 104 110T236 98 372 106 484 92v82H-4Z"/>
  <path fill="var(--field)" d="M-4 142Q110 122 236 134T484 130v44H-4Z"/>
  ${tree(24, 130)}${tree(50, 138)}${tree(440, 128)}${tree(464, 136)}
  <path fill="#ff8a45" d="M82 26h8v104h-8ZM390 26h8v104h-8Z"/>
  <rect x="72" y="17" width="336" height="13" rx="3" fill="#ffdc3d"/>
  <path fill="none" stroke-width="1.3" d="${Array.from({ length: 13 }, (_, i) => `M${84 + i * 24} 30l12-13 12 13`).join("")}"/>
  <path fill="none" stroke-width="2.4" stroke-dasharray="4 5" d="M185 112h110"/>
  <rect x="198" y="91" width="84" height="40" rx="9" fill="var(--sky)" stroke-dasharray="6 5"/>
  ${block(100, 88, "#ffdc3d", "#f4a638", "M129 108a8 8 0 1 1-16 0 8 8 0 1 1 16 0M121 103.500v5l3 2")}
  ${block(296, 88, "#adedd3", "#54be99", "m311 108 5 5 9-10")}
  <rect x="66" y="131" width="348" height="16" rx="8" fill="#494767"/>
  <g fill="#fff194" stroke-width="1.2">${rollers}</g>
  <path fill="#494767" d="M96 147h10v12H96ZM374 147h10v12h-10ZM235 147h10v12h-10Z"/>
  <g class="hoist">
    <path fill="none" stroke-width="2.2" d="M240 8v26M240 34l-28 11M240 34l28 11"/>
    ${block(198, 45, "#d5ccff", "#8273c7", "M219 55q1 9 10 10-9 1-10 10-1-9-10-10 9-1 10-10Z")}
  </g>
  <rect x="223" y="12" width="34" height="16" rx="4" fill="#fa873c"/>
  <path fill="none" d="M232 20h16"/>
</svg>`

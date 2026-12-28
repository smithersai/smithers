// Same control in the Effect shell, Starlight and the self-contained sites.
// The list is static. No session data, storage or network requests on open.
;(() => {
  if (!globalThis.customElements || !HTMLElement.prototype.showPopover || customElements.get("smithers-products")) return
  const products = [
    ["home", "Smithers", "Product overview", "https://smithers.sh/", "M3 10l9-7 9 7v10H3zM9 20v-7h6v7", "ink"],
    ["flows", "Flows", "Build a workflow", "https://flows.smithers.sh/", "M3 9h6v6H3zM15 3h6v6h-6zM15 15h6v6h-6zM9 12h3V6h3m-3 6v6h3", "ran"],
    ["factory", "Factory", "Explore a build", "https://factory.smithers.sh/", "M2 7l10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5", "warning"],
    ["ci", "CI", "Run affected checks", "https://ci.smithers.sh/", "M3 12l6 6L21 6M3 5h6M3 21h18", "success"],
    ["agents", "Agents", "Configure an agent", "https://smithers.sh/agents", "M12 3v4M5 7h14v13H5zM2 11v5m20-5v5M9 12v2m6-2v2", "success"],
    ["bazel", "Bazel", "Map build concepts", "https://bazel.smithers.sh/", "M12 2l10 6v9l-10 5-10-5V8zM2 8l10 5 10-5M12 13v9", "ran"],
    ["cloud", "Cloud", "Cloud and local CI", "https://smithers.sh/pricing", "M7 18h11a4 4 0 0 0 0-8 7 7 0 0 0-13-1 4.6 4.6 0 0 0 2 9z", "success"],
    ["vibe", "VibeLang", "Try the playground", "https://vibelang.sh/play", "M2 12h3l3-8 4 16 4-16 3 8h3", "run"],
    ["docs", "Docs", "Guides and reference", "https://smithers.sh/docs/", "M12 6Q6 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14", "brand"],
    ["source", "Open Source", "Browse packages", "https://smithers.sh/open-source", "M8 6l-6 6 6 6m8-12 6 6-6 6M14 3l-4 18", "ink"]
  ]
  const icon = path => `<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><path d="${path}"/></svg>`
  class ProductMenu extends HTMLElement {
    connectedCallback() {
      if (this.shadowRoot) return
      const root = this.attachShadow({ mode: "open" })
      const current = this.getAttribute("current")
      const inShell = ["home", "agents", "cloud", "source"].includes(current)
      const destination = href => inShell && href.startsWith("https://smithers.sh/") && !href.startsWith("https://smithers.sh/docs/")
        ? new URL(href).pathname : href
      root.innerHTML = `<style>
        :host { display: inline-flex; vertical-align: middle; flex: none;
          --fg: var(--sm-ink,var(--ink)); --sub: var(--sm-muted,var(--muted));
          --bg: var(--sm-surface,var(--surface)); --edge: var(--sm-line,var(--line));
          --active: var(--sm-brand,var(--accent)); --highlight: var(--sm-signal,var(--signal)); }
        * { box-sizing: border-box }
        button, nav { color: var(--fg); font: 550 14px/1.3 var(--sm-sans,var(--sans,system-ui)); letter-spacing: -.01em }
        button { display: flex; align-items: center; justify-content: center; gap: 7px; padding: 0 10px;
          min-height: 36px; border: 1px solid var(--edge); border-radius: 8px; background: var(--bg); cursor: pointer }
        button svg { width: 16px; color: var(--sub) }
        button:has(+ :popover-open) { border-color: var(--active); color: var(--active) }
        button:has(+ :popover-open) svg { color: inherit }
        button:is(:hover,:has(+ :popover-open)), a:hover { background: color-mix(in srgb, var(--active) 7%,var(--bg)) }
        :focus-visible { outline: 2px solid var(--active); outline-offset: 2px }
        nav { position: fixed; inset: auto; margin: 0; width: min(368px,100vw - 24px); padding: 8px;
          color: var(--fg); background: var(--bg); border: 1px solid var(--edge); border-radius: 14px;
          box-shadow: 0 4px 12px #1716270d,0 16px 48px #17162729; overscroll-behavior: contain; overflow: auto }
        nav:popover-open { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 4px }
        a { display: grid; align-content: start; grid-template-columns: 26px 1fr; align-items: center;
          position: relative; text-decoration: none; color: inherit; gap: 7px; padding: 11px 10px; border-radius: 9px; font-weight: 650;
          scroll-margin: 8px; overflow-wrap: anywhere }
        a:focus-visible { outline-offset: -2px; background: color-mix(in srgb, var(--active) 8%, var(--bg)) }
        a[aria-current] i { background: var(--highlight); color: var(--sm-onSignal,#242032) !important }
        a[aria-current]::after {
          content: ""; position: absolute; top: 10px; right: 9px; width: 7px; height: 4px;
          border: solid currentColor; border-width: 0 0 1.5px 1.5px; transform: rotate(-45deg)
        }
        i { background: color-mix(in srgb,currentColor 10%,var(--bg)); display: grid; place-items: center; width: 26px; height: 26px; border-radius: 6px }
        small { grid-column: 1/-1; color: var(--sub); font-size: 12px; font-weight: 450 }
        a[aria-current] { background: color-mix(in srgb,var(--highlight) 16%,var(--bg)); box-shadow: inset 0 0 0 1px color-mix(in srgb,var(--highlight) 78%,var(--edge)) }
        @media(max-width: 900px) { button { width: 40px; height: 40px } button span { display: none } button svg { width: 18px } }
        @media(pointer:coarse) { button { min-width: 44px; min-height: 44px } }
        @media(max-width: 390px) { a[aria-current]::after { display: none } }
        @media(max-width: 360px) { a { gap: 5px; padding: 9px 6px; font-size: 13px } }
        @media(prefers-reduced-motion:no-preference) {
          nav:popover-open { animation: enter .14s ease-out }
          button, a { transition: background-color .15s, color .15s, border-color .15s }
          i { transition: transform .16s ease-out }
          a:is(:hover,:focus-visible) i { transform: translateY(-2px) }
          @keyframes enter { from { opacity: .45; translate: 0 -4px } }
        }
        @media print { :host { display: none } }
      </style>
      <button type="button" aria-label="Smithers products" title="Smithers products" popovertarget="products">
        ${icon("M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z")}<span>Products</span>
      </button><nav id="products" aria-label="Smithers products" popover>
        ${products.map(([id, title, note, href, path, color]) =>
          `<a href="${destination(href)}" target="_self" ${id === current ? 'aria-current="true"' : ""}>
            <i style="color:var(--sm-${color},var(--active))">${icon(path)}</i>${title}<small>${note}</small></a>`
        ).join("")}
      </nav>`
      const button = root.querySelector("button")
      const panel = root.querySelector("nav")
      const place = () => {
        const { left, bottom } = button.getBoundingClientRect()
        // beforetoggle runs while the popover is still display:none.
        const width = Math.min(368, document.documentElement.clientWidth - 24)
        panel.style.width = width + "px"
        const edge = document.documentElement.clientWidth - width - 12
        panel.style.left = Math.max(12, Math.min(left, edge)) + "px"
        const top = Math.max(12, Math.min(bottom + 8, innerHeight - 156))
        panel.style.top = top + "px"
        panel.style.maxHeight = `calc(100dvh - ${top + 12}px)`
      }
      panel.addEventListener("beforetoggle", event => {
        if (event.newState === "open") place()
      })
      panel.addEventListener("toggle", () => {
        this.cleanup?.()
        if (!panel.matches(":popover-open")) return
        const close = () => panel.hidePopover()
        window.addEventListener("resize", place)
        window.addEventListener("scroll", close)
        this.cleanup = () => {
          window.removeEventListener("resize", place)
          window.removeEventListener("scroll", close)
        }
      })
      // Keep ordinary links and native Tab order. Arrow keys follow the two columns.
      const links = Array.from(panel.querySelectorAll("a"))
      root.addEventListener("keydown", event => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
        const open = panel.matches(":popover-open")
        const index = links.indexOf(event.target)
        const { key } = event
        if (!open && (event.target !== button || !["ArrowDown", "ArrowUp"].includes(key))) return
        if (key === "Escape") {
          panel.hidePopover()
          button.focus({ preventScroll: true })
        } else {
          let next
          if (key === "Home") next = 0
          else if (key === "End") next = links.length - 1
          else if (key === "ArrowDown") next = index < 0 ? 0 : index + 2
          else if (key === "ArrowUp") next = index < 0 ? links.length - 1 : index - 2
          else if (key === "ArrowRight") next = index + 1
          else if (key === "ArrowLeft") next = index - 1
          else return
          if (!open) panel.showPopover()
          links[next]?.focus()
        }
        event.preventDefault()
        event.stopPropagation()
      })
      root.addEventListener("focusout", event => {
        if (event.relatedTarget && !root.contains(event.relatedTarget) && panel.matches(":popover-open")) panel.hidePopover()
      })
    }
    disconnectedCallback() { this.cleanup?.() }
  }
  customElements.define("smithers-products", ProductMenu)
})()

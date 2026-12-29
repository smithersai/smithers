import { proof } from "./content.mjs"

const [native, shared] = proof.rows
const gb = mb => (mb / 1000).toFixed(1) + " GB"
const saved = Math.round(100 * (1 - shared.megabytes / native.megabytes))

const chapters = [
  {
    scene: "water", label: "Parallel agents", title: "Cheap file systems",
    body: h => h.p.children("Each agent gets its own workspace. Unchanged files share storage."),
    picture: "lilies"
  },
  {
    scene: "bank", label: "Example · Grove (sfs) on macOS", title: "One copy on disk",
    body: h => h.div.children(
      h.p.attr("aria-live", "polite").children(
        h.span.class("original").children("Identical files share space, even in ", h.code.children("node_modules"), "."),
        h.span.class("revised").children("Only ", h.code.children("fix-login"), " gets a new copy. The other branch keeps the original.")),
      h.button.class("edit-file").attr("type", "button").attr("aria-pressed", "false").children(
        h.span.class("original").children("Edit utils.ts"),
        h.span.class("revised").children("Undo edit"))),
    picture: "roots"
  },
  {
    scene: "ferns", label: "Disk benchmark · Three agents", title: saved + "% less disk",
    body: h => h.div.class("measurement").children(
      h.p.children(proof.note, " Grove used ", gb(shared.megabytes), " and saved ",
        gb(native.megabytes - shared.megabytes), ". ", h.strong.children(proof.cost)),
      h.a.class("learn").attr("href", proof.source[1]).children(proof.source[0], " →")),
    picture: "fronds"
  },
  {
    scene: "seeds", label: "macOS and Linux", title: "Native Git worktrees",
    body: h => h.div.children(
      h.p.children("Each branch runs its own install. Unchanged files share disk blocks where supported."),
      h.a.class("learn").attr("href", "/docs/worktrees/").children("Worktrees guide →")),
    picture: "worktrees"
  },
  {
    scene: "forest", label: "Try it on your repo", title: "Room to branch out",
    body: (h, connectButton) => h.div.class("last").children(
      h.p.children("Connect your agent or ask it to open grovefs.org."),
      h.div.class("local-actions").children(connectButton(h)),
      h.div.class("start-links").children(
        h.a.attr("href", "/llms.txt").children("Agent guide ↗"),
        h.a.attr("href", "/docs/quickstart/").children("Quickstart →")))
  }
]

function comparison(h) {
  return h.figure.class("proof").attr("aria-labelledby", "ferns-title").children(
    h.dl.children(...proof.rows.map(({ label, megabytes }, i) => h.div.children(
      h.dt.children(label),
      h.dd.children(h.b.children(gb(megabytes)), " ", h.span.children(gb(megabytes / 3) + " each"),
        h.div.class("track").attr("aria-hidden", "true").children(
          h.div.attr("style", "width:" + (megabytes / native.megabytes * 100).toFixed(2) + "%")
            .children(i ? "{{fern-short}}" : "{{fern-long}}"))
      ))))
  )
}

function chapterBody(h, { scene, label, title, body, picture }, connectButton) {
  const text = [
    h.p.class("chapter-label").children(label),
    h.h2.attr("id", scene + "-title").children(title),
    body(h, connectButton)
  ]
  if (!picture) return h.div.children(...text)
  return h.div.class("lesson").children(
    h.div.class("explanation").children(...text),
    picture === "fronds" ? comparison(h) : h.figure.class("drawing").children("{{" + picture + "}}"))
}

const paths = {
  arrow: "M12 3v17m-7-7 7 7 7-7",
  close: "M5 5l14 14M5 19L19 5",
  pause: "M8 5v14m8-14v14",
  play: "M6 4v16l13-8Z",
}

export function draw(h, icon) {
  return h.span.class("glyph " + icon).attr("aria-hidden", "true").children("{{" + icon + "}}")
}

export function icons(html) {
  return html.replace(/{{(arrow|close|pause|play)}}/g, (_, name) =>
    `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${name === "pause" ? 3 : 1.7}" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>`)
}

export function cover(h, connectButton, lead) {
  return h.div.class("cover").children(
    h.div.class("landscape").attr("aria-hidden", "true").children(
      h.div.class("panorama").children(
        h.img.class("shore").attr("src", "/art/bank.webp").attr("alt", ""),
        "{{forest}}",
        h.canvas.class("growth")),
      h.canvas.class("wind")),
    h.div.class("pitch").children(
      h.h1.attr("aria-label", "Grove").children(...[..."Grove"].map(letter => h.span.children(letter))),
      h.p.class("lead").children(lead),
      h.div.class("local-actions").children(connectButton(h))
    ),
    h.a.class("explore").attr("href", "#water").children("Scroll to explore", draw(h, "arrow"))
  )
}

export function story(h, connectButton) {
  return h.section.class("story").attr("id", "product").attr("aria-label", "How Grove works").children(
    h.div.class("plates").attr("aria-hidden", "true").children(
      ...chapters.map(({ scene }) => h.img.attr("alt", "").attr("loading", "lazy")
        .attr("src", "/art/" + scene + ".webp")),
      h.canvas.class("shoal")),
    h.div.class("rail").children(
      h.nav.attr("aria-label", "How it works").children(...chapters.map(({ scene, title }) =>
        h.a.attr("href", "#" + scene).attr("aria-label", title).children(h.span.children(title))))),
    h.div.class("chapters").children(...chapters.map((chapter, index) => {
      const { scene } = chapter
      const next = chapters[index + 1]
      return h.section.class("chapter").attr("id", scene).attr("aria-labelledby", scene + "-title").children(
        chapterBody(h, chapter, connectButton),
        ...(scene === "water" ? [h.button.attr("type", "button").attr("data-swim", "")
          .attr("aria-label", "Pause animation").children(draw(h, "pause"), draw(h, "play"))] : []),
        ...(next ? [h.a.class("next").attr("href", "#" + next.scene)
          .attr("aria-label", next.title).children(draw(h, "arrow"))] : []))
    })))
}

const clients = [
  ["claude", "Claude Code"], ["codex", "Codex"], ["cursor", "Cursor"],
  ["agy", "Antigravity"], ["other", "Other agent"]
]
export function connectPanel(h) {
  const button = () => h.button.attr("type", "button")
  return h.div.attr("id", "connect").attr("popover", "auto").attr("role", "dialog")
    .attr("aria-labelledby", "connection-title").children(
      button().class("dismiss").attr("aria-label", "Close").attr("popovertarget", "connect")
        .attr("popovertargetaction", "hide").children(draw(h, "close")),
      h.h2.attr("id", "connection-title").children("Connect agent"),
      h.p.class("connection-status").attr("role", "status").children("Connect to this tab"),
      h.div.class("routes choices").children(
        button().attr("data-local", "").children(h.span.children("This computer",
          h.small.children("Use a local helper with Bun. No Grove account or relay. Your model may need internet."))),
        button().attr("data-hosted", "").children(h.span.children("Grove Cloud",
          h.small.children("Sign in online. Grove relays the section, navigation and captions to an agent on any device.")))),
      h.div.class("local-setup").attr("hidden", "").children(
        h.p.children("1. ", h.a.attr("download", "grove-local.mjs").attr("href", "/grove-local.mjs").children("Download the helper"),
          " for your agent. You’ll need Bun and a desktop browser that allows loopback connections."),
        h.p.children("2. Send your agent these instructions."),
        button().attr("id", "local-copy").children("Copy local instructions"),
        h.pre.attr("id", "local-prompt").attr("hidden", "").attr("tabindex", "0").children(
          "Pair this Grove tab locally. With my approval, use the reviewed grove-local.mjs I downloaded as a session-only stdio MCP server. Run bun --no-env-file --no-install with the absolute path to that file. No project changes, installs, file scans or Grove login. Call start_local_pairing and show me the port and comparison code. Wait for me to compare and approve in Grove. Then check get_grove_state. Never approve for me or switch to a hosted connection."),
        h.form.attr("id", "local-form").children(
          h.label.attr("for", "local-port").children("3. Enter the port your agent shows you."),
          h.input.attr("id", "local-port").attr("aria-label", "Local port").attr("inputmode", "numeric")
            .attr("maxlength", "5").attr("autocomplete", "off").attr("placeholder", "Port"),
          h.button.attr("type", "submit").children("Compare code")),
        h.small.children("Only allow loopback on a trusted device. Grove shares your current section after you approve.")),
      h.div.class("choose").attr("hidden", "").children(
        h.p.attr("id", "instruction").attr("aria-live", "polite").children("Choose your agent, then paste the prompt in your project."),
        h.div.class("choices").children(...clients.map(([id, name]) =>
          button().attr("data-client", id).children(
            ["claude", "codex", "cursor"].includes(id)
              ? h.img.attr("alt", "").attr("src", "/" + id + ".svg").attr("width", "22").attr("height", "22")
              : h.span.attr("aria-hidden", "true").class("symbol").children(id === "agy" ? "✧" : "⌘"),
            h.span.children(name), "{{copy}}"))),
        h.details.children(h.summary.children("View prompt"),
          h.pre.attr("id", "prompt").attr("tabindex", "0").children("")),
        h.small.children("Your agent adds Grove to your project. Sign in with GitHub or email in the browser, then confirm the code here.")),
      h.div.class("confirm-pair").attr("hidden", "").children(
        h.p.children("Does your agent show this code?"),
        h.div.attr("id", "pair-code").attr("aria-live", "polite").children(""),
        h.small.children("Only approve a match. Share this tab’s current section and allow navigation, opening the workspace and showing captions. No file access."),
        h.small.attr("id", "grant-length").children(""),
        h.div.class("pair-actions").children(
          button().attr("data-decline", "").children("Decline"),
          button().attr("data-approve", "").children("Approve match"))),
      h.div.class("manage").attr("hidden", "").children(
        button().attr("data-rotate", "").children("New invite"),
        button().attr("data-disconnect", "").children("Disconnect")),
      button().attr("id", "other-method").attr("hidden", "").children("← Connection options"),
      button().attr("id", "use-browser").children("Open workspace without an agent →"),
      h.p.class("direct").children(h.a.attr("href", "/docs/mcp/").children("Setup guide"), " · ", h.a.attr("href", "/llms.txt").children("Agent guide")))
}

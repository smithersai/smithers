import { prompt, promptNote, proof } from "./content.mjs"

const chapters = [
  {
    scene: "water", label: "Parallel agents", title: "A folder for every branch",
    body: h => h.p.children("One agent fixes login while another writes tests. Each works in its own folder, so neither has to switch branches or stash the other’s edits.")
  },
  {
    scene: "bank", label: "Shared storage", title: "One copy on disk",
    body: h => h.p.children("On macOS, ", h.code.children("sfs"), " stores identical files once, even inside ",
      h.code.children("node_modules"), " and build output. Edit a file and only your branch sees the change.")
  },
  {
    scene: "ferns", label: "Disk usage", title: proof.title, body: comparison
  },
  {
    scene: "seeds", label: "macOS and Linux", title: "Native Git worktrees",
    body: h => h.div.children(
      h.p.children("Prefer a regular Git checkout? On supported disks, unchanged files share space. Each branch runs its own install."),
      h.code.class("command").children("smthrs worktrees create fix-login"),
      h.a.class("learn").attr("href", "/docs/worktrees/").children("Read the worktrees guide →"))
  },
  {
    scene: "forest", label: "Try it on your repo", title: "Room to branch out",
    body: (h, copyButton) => h.div.class("last").children(
      h.p.children(promptNote),
      h.div.class("local-actions").children(copyButton(h)),
      h.div.class("start-links").children(
        h.button.attr("type", "button").attr("popovertarget", "install").children("View prompt"),
        h.a.attr("href", "/docs/quickstart/").children("Quickstart →")),
      h.div.attr("id", "install").attr("popover", "auto").attr("aria-labelledby", "prompt-label").children(
        h.div.children(h.b.attr("id", "prompt-label").children("Install prompt"),
          h.button.attr("type", "button").attr("popovertarget", "install").attr("popovertargetaction", "hide").children("Close")),
        h.pre.attr("id", "prompt").attr("tabindex", "0").attr("aria-labelledby", "prompt-label").children(prompt)))
  }
]

function comparison(h) {
  const most = Math.max(...proof.rows.map(row => row.megabytes))
  const gb = mb => (mb / 1000).toFixed(1) + " GB"
  return h.figure.class("proof").attr("aria-labelledby", "ferns-title").children(
    h.dl.children(...proof.rows.map(({ label, megabytes }) => h.div.children(
      h.dt.children(label),
      h.dd.children(h.b.children(gb(megabytes)), " ", h.span.children(gb(megabytes / 3) + " each"),
        h.div.class("track").attr("aria-hidden", "true").children(
          h.div.attr("style", "width:" + (megabytes / most * 100).toFixed(2) + "%"))
      )))),
    h.figcaption.children(proof.note, " ", h.strong.children(proof.cost), " ",
      h.a.attr("href", proof.source[1]).children(proof.source[0]))
  )
}

const paths = {
  arrow: "M12 3v17m-7-7 7 7 7-7",
  external: "M5 19 19 5M6 5h13v13",
  replay: "M3 10a9 9 0 1 1 1.9 8M3 4v6h6",
  pause: "M8 5v14m8-14v14",
  play: "M6 4v16l13-8Z",
  sound: "M2 10v4m4-7v10m4-14v18m4-13v8m4-11v14m4-9v4",
}

export function draw(h, icon) {
  return h.span.class("glyph " + icon).attr("aria-hidden", "true").children("{{" + icon + "}}")
}

export function icons(html) {
  return html.replace(/{{(arrow|external|replay|pause|play|sound)}}/g, (_, name) =>
    `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${name === "pause" ? 3 : 1.7}" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>`)
}

function control(h, name, label, ...children) {
  return h.button.attr("type", "button").attr("aria-label", label).attr("title", label)
    .attr("data-" + name, "").children(...children)
}

export function cover(h, copyButton, lead) {
  return h.div.class("cover").children(
    h.div.class("landscape").attr("aria-hidden", "true").children(
      h.div.class("panorama").children(
        h.img.class("shore").attr("src", "/art/bank.webp").attr("alt", ""),
        "{{forest}}",
        h.canvas.class("growth")),
      h.canvas.class("wind")),
    h.div.class("pitch").children(
      h.h1.children("Smithers ", h.em.children("Trees")),
      h.p.class("lead").children(lead),
      h.div.class("local-actions").children(copyButton(h),
        h.p.class("copied-note").attr("hidden", "").attr("aria-live", "polite").children("Paste into Claude Code or Codex in your repo."))
    ),
    h.div.class("foot").children(
      control(h, "audio", "Turn sound on", draw(h, "sound"), h.span.children("Sound off")),
      h.a.class("explore").attr("href", "#water").children("Scroll to explore", draw(h, "arrow")),
      h.div.class("playback").children(
        control(h, "replay", "Replay growth", draw(h, "replay")),
        control(h, "motion", "Pause animation", draw(h, "pause"), draw(h, "play"))))
  )
}

export function story(h, copyButton) {
  return h.section.class("story").attr("id", "product").attr("aria-label", "How Smithers Trees works").children(
    h.div.class("plates").attr("aria-hidden", "true").children(
      ...chapters.map(({ scene }) => h.img.attr("alt", "").attr("loading", "lazy")
        .attr("src", "/art/" + scene + ".webp")),
      h.canvas.class("shoal")),
    h.div.class("rail").children(
      h.nav.attr("aria-label", "How it works").children(...chapters.map(({ scene, title }) =>
        h.a.attr("href", "#" + scene).attr("aria-label", title).children(h.span.children(title))))),
    h.div.class("chapters").children(...chapters.map(({ scene, label, title, body }, index) => {
      const next = chapters[index + 1]
      return h.section.class("chapter").attr("id", scene).attr("aria-labelledby", scene + "-title").children(
        h.div.children(
          h.p.class("chapter-label").children(label),
          h.h2.attr("id", scene + "-title").children(title),
          body(h, copyButton),
          ...(scene === "water" ? [control(h, "swim", "Pause animation", draw(h, "pause"), draw(h, "play"))] : []),
          ...(next ? [h.a.class("next").attr("href", "#" + next.scene)
            .attr("aria-label", next.title).children(draw(h, "arrow"))] : [])))
    })))
}

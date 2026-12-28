// The cover is a time-lapse. The chapters that follow are in fossil-record order.
export const chapters = [
  {
    scene: "water", date: "1 billion years ago", title: "Green in the sea",
    text: "Long before there were leaves, green algae caught sunlight in shallow seas. Some of the oldest fossils are just two millimeters tall."
  },
  {
    scene: "bank", date: "470 million years ago", title: "A foothold on land",
    text: "Tiny plants spread across damp ground. Without roots or wood, they hugged the shore and scattered spores."
  },
  {
    scene: "ferns", date: "385 million years ago", title: "The first forests",
    text: "With vessels to carry water up their trunks, trees rose above the wetlands. For the first time, entire forests cast shade."
  },
  {
    scene: "seeds", date: "360 million years ago", title: "A forest in a seed",
    text: "A protective coat and a store of food gave a young plant time to wait. It could take root far from the water’s edge."
  },
  {
    scene: "forest", date: "Today", title: "Room to branch out",
    text: "Flowers and fruit have changed how seeds travel. Birds carry some. Others catch the breeze. And every tree grows new branches from a shared trunk."
  }
]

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

export function story(h) {
  return h.section.class("story").attr("aria-label", "The evolution of plants").children(
    h.div.class("plates").attr("aria-hidden", "true").children(
      ...chapters.map(({ scene }) => h.img.attr("alt", "").attr("loading", "lazy")
        .attr("src", "/art/" + scene + ".webp"))),
    h.div.class("rail").children(
      h.a.attr("href", "#product").children("Skip to Trees", draw(h, "arrow")),
      h.nav.attr("aria-label", "Eras").children(...chapters.map(({ scene, title, date }) =>
        h.a.attr("href", "#" + scene).attr("aria-label", date + " — " + title)
          .children(h.span.children(date))))),
    h.div.class("chapters").children(...chapters.map(({ scene, date, title, text }, index) => {
      const next = chapters[index + 1]
      return h.section.class("era").attr("id", scene).attr("aria-label", date).children(
        h.div.children(
          h.p.class("date").children(date),
          h.h2.children(title), h.p.children(text),
          h.a.class("next").attr("href", next ? "#" + next.scene : "#product")
            .attr("aria-label", next ? "Next era, " + next.title : "How Smithers Trees works")
            .children(next ? "" : "How Smithers Trees works", draw(h, "arrow"))))
    })))
}

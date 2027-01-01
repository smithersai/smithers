// The ci.smithers.sh homepage (design §3). Every section reads without
// JavaScript or CSS: the walkthrough is native radios over ordered lists, and
// walkthrough.js only adds URL fragments. Copy and data live in content.mjs.
import { agents, chain, comparison, heads, knobs, page, pillars, release, scenarios, shapes } from "./content.mjs"
import { agentChip, cloudSection, copyPrompt, ecosystem } from "./components.mjs"

const shape = (h, name) => h.span.class("shape " + name).attr("aria-hidden", "true").children(shapes[name])
const rich = (h, parts) => parts.map(part => Array.isArray(part) ? h[part[0]].children(part[1]) : part)

// One span per word keeps the pinned command on whole words when it wraps.
// The status monitor matches either this form or the plain command.
const command = h => h.code.children(...release.command.split(" ").flatMap((word, i) =>
  i === 0 ? [h.span.children(word)] : [" ", h.span.children(word)]))

function chainView(h) {
  return h.figure.class("chain").attr("aria-labelledby", "chain-caption").children(
    h.p.class("tag").children("Illustrative example · orchard/press"),
    h.dl.class("positions").children(...chain.positions.map(({ shape: name, label, oid, detail }) =>
      h.div.class("position " + name).children(
        h.dt.children(shape(h, name), label),
        h.dd.children(h.code.children(oid), h.small.children(detail))
      ))),
    h.ol.class("revisions").attr("aria-label", "Revisions, oldest first").children(...chain.revisions.map(({ shape: name, oid, state }) =>
      h.li.class(name).children(shape(h, name), h.code.children(oid), h.small.children(state)))),
    h.p.class("leapfrog").children(chain.leapfrog),
    h.figcaption.attr("id", "chain-caption").children(page.caption)
  )
}

function hero(h) {
  return h.section.class("intro").attr("aria-labelledby", "hero-heading").children(
    h.div.class("pitch").children(
      h.p.class("eyebrow").children(page.eyebrow),
      h.h1.attr("id", "hero-heading").children(page.heading),
      h.p.class("lead").children(...rich(h, page.body)),
      h.div.class("hero-actions").children(
        h.a.class("action primary").attr("href", "#attach").children("Try locally"),
        h.a.class("action").attr("href", "#walkthrough").children("Watch a queue recover")
      )
    ),
    chainView(h)
  )
}

function attach(h, promptText) {
  return h.section.class("band attach").attr("id", "attach").attr("aria-labelledby", "attach-heading").children(
    h.div.children(
      h.h2.attr("id", "attach-heading").children("Try it locally"),
      h.div.class("manual-start").attr("data-verb", release.verb).children(command(h)),
      release.attach ? "" : h.p.class("release-note").children(page.unreleased),
      h.p.class("prerequisites").children(h.strong.children("Prerequisites "), page.prerequisites, " ",
        h.a.attr("href", "/docs/about/untrusted").children("Untrusted repositories")),
      h.a.class("status-link").attr("href", "/status").children("Check status")
    ),
    h.div.class("dock").attr("id", "benchmark").children(h.div.class("local-actions").children(
      copyPrompt(h, "benchmark", promptText, true, "Copy agent instructions"),
      h.a.class("preview-link action").attr("href", "/docs/getting-started/quickstart").children("Quickstart")
    ))
  )
}

function scenario(h, { id, label, summary, steps, note }, i) {
  return h.section.class("scenario").attr("id", "scenario-" + id).attr("data-scenario", id)
    .attr("aria-labelledby", "scenario-" + id + "-heading").children(
      h.h3.attr("id", "scenario-" + id + "-heading").children(h.span.class("count").children(i + 1 + " · "), label),
      h.p.class("summary").children(summary),
      h.ol.class("steps").children(...steps.map(([name, state, text]) => h.li.class(name).children(
        h.strong.children(shape(h, name), state), h.span.children(text)))),
      note ? h.p.class("note").children(note) : ""
    )
}

function walkthrough(h) {
  return h.section.class("band walkthrough").attr("id", "walkthrough").attr("aria-labelledby", "walkthrough-heading").children(
    h.div.class("band-heading").children(
      h.h2.attr("id", "walkthrough-heading").children("How it works"),
      h.p.class("tag").children("Illustrative examples")
    ),
    h.fieldset.class("scenario-picker").children(
      h.legend.children("Choose a scenario"),
      ...scenarios.map(({ id, label }, i) => {
        const input = h.input.attr("type", "radio").attr("name", "scenario").attr("value", id)
          .attr("aria-controls", "scenario-" + id)
        return h.label.class("option").children(i === 0 ? input.attr("checked", "") : input, h.span.children(label))
      })
    ),
    h.div.class("scenarios").children(...scenarios.map((item, i) => scenario(h, item, i)))
  )
}

function twoHeads(h) {
  return h.section.class("band heads").attr("id", "heads").attr("aria-labelledby", "heads-heading").children(
    h.h2.attr("id", "heads-heading").children("Two heads, one self-healing primitive"),
    h.ol.class("three").children(...heads.map(([name, label, text]) => h.li.class(name).children(
      h.h3.children(shape(h, name), label), h.p.children(text)))),
    h.p.class("primitive").children(
      "Guard traps, failed checks, broken cache entries, cold-audit failures, queue withdrawals and local sync all recover one way: ",
      h.strong.children("bisect → lock HEAD → reorg + rebase"), ". ",
      h.a.attr("href", "/docs/concepts/recovery").children("Recovery")
    )
  )
}

function pillarsView(h) {
  return h.section.class("band pillars").attr("aria-labelledby", "pillars-heading").children(
    h.h2.attr("id", "pillars-heading").children("What attach sets up"),
    h.div.class("cards").children(...pillars.map(([title, text]) => h.article.children(h.h3.children(title), h.p.children(text))))
  )
}

function compare(h) {
  const [before, after] = comparison.columns
  return h.section.class("band compare").attr("aria-labelledby", "compare-heading").children(
    h.h2.attr("id", "compare-heading").children("Before and after"),
    h.table.children(
      h.thead.children(h.tr.children(h.th.attr("scope", "col").children(""), h.th.attr("scope", "col").children(before),
        h.th.attr("scope", "col").children(after))),
      h.tbody.children(...comparison.rows.map(([topic, usual, smithers]) => h.tr.children(
        h.th.attr("scope", "row").children(topic), h.td.attr("data-label", before).children(usual),
        h.td.attr("data-label", after).children(smithers))))
    ),
    h.a.attr("href", "/docs/about/benchmarks").children("Measured results")
  )
}

function controls(h) {
  return h.section.class("band controls").attr("id", "controls").attr("aria-labelledby", "controls-heading").children(
    h.div.children(
      h.h2.attr("id", "controls-heading").children("Two knobs"),
      h.dl.class("knobs").children(...knobs.map(([name, value, text]) => h.div.children(
        h.dt.children(name, " ", h.code.children(value)), h.dd.children(text)))),
      h.a.attr("href", "/docs/concepts/cache-triage").children("Cache health and cold audits")
    ),
    h.div.attr("id", "agent-view").children(
      h.h2.attr("id", "agents-heading").children("Give your coding agent the same view"),
      h.div.class("agent-logos").attr("role", "group").attr("aria-labelledby", "agents-heading").children(
        ...agents.map(([name, file]) => agentChip(h, name, file))),
      h.a.attr("href", "/docs/getting-started/agents").children("Connect your agent")
    )
  )
}

export function landing(h, promptText) {
  return h.main.class("hero").attr("id", "main").children(
    hero(h),
    attach(h, promptText),
    walkthrough(h),
    twoHeads(h),
    pillarsView(h),
    ecosystem(h),
    compare(h),
    controls(h),
    cloudSection(h)
  )
}

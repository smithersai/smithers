// The insert dialog is independent of the sidebar filter. All choices go
// through the same click handlers as the library, including local components.
import { isTrigger, lanes, libraryBlock, types } from "./blocks.mjs"
import { listComponents, matches } from "./component-ops.mjs"
import { esc, icon } from "./icons.mjs"

const hints = {
  agent: "Give a model a task and instructions.",
  tool: "Use a tool or a connected service.",
  eval: "Score the result against a rubric.",
  approve: "Pause for a person to decide.",
  output: "Return the result in a chosen format.",
  branch: "Choose a path based on a condition.",
  parallel: "Run paths together and wait for all.",
  repeat: "Loop until a condition is met.",
  fanout: "Split work across paths and merge the results.",
  gather: "Combine independent findings into one answer.",
  map: "Run the same steps for each item.",
  race: "Keep the first successful result.",
  quorum: "Wait for enough paths to succeed.",
  retry: "Try a failed step again after a delay.",
  timeout: "Switch paths if work takes too long.",
  catch: "Recover when a step fails.",
  debate: "Compare competing answers with a referee.",
  optimizer: "Refine an answer using feedback.",
  memory: "Read or write a saved value.",
  suite: "Run a set of checks and score the results."
}

function context(slot, flow, nodes) {
  const { list, index } = slot
  const parent = body => nodes.find(({ step }) => step.lists.includes(body))
  const owner = parent(list)?.step
  const lane = owner && lanes(owner)[owner.lists.indexOf(list)]
  const previous = list[index - 1] ?? owner ?? flow.trigger
  let next = list[index]
  // A lane can lead into a join, a loop condition or the enclosing sequence.
  for (let node = parent(list); !next && node; node = parent(node.list)) {
    const { kind } = node.step
    const name = types[kind].join ?? types[kind].close ?? (kind === "repeat" ? "Until" : null)
    next = name ? { kind, name } : node.list[node.list.indexOf(node.step) + 1]
  }
  return { previous, next, lane }
}

const normalize = text => text.toLowerCase().replace(/[- /]+/g, "")
const blocks = Object.entries(types).filter(([kind]) => !isTrigger(kind)).map(([kind, type]) => ({
  kind, ...type, description: hints[kind] ?? type.field
}))

export function stepPicker(slot, flow, nodes, library) {
  const { previous, next, lane } = context(slot, flow, nodes)
  const components = listComponents(library).map(item => ({
    kind: "component", color: "green", label: item.name, description: item.description,
    group: item.source === "mine" ? "Mine" : "Smithers components", item
  }))
  const choices = [...blocks, ...components]
  const origin = previous?.name ?? "Inputs"
  const path = [origin, lane, next?.name ?? "End"].filter(Boolean)
  const where = path.map(name => `<span>${esc(name)}</span>`).join(" → ")
  const neighbor = step => step ? `<span class="step-neighbor ${types[step.kind]?.color ?? "green"}">
    ${icon(step.kind, 16)}<span>${esc(step.name)}</span></span>` : '<i class="step-end"></i>'
  const html = `<div class="heading"><div><h2>Insert step</h2><p title="${esc(path.join(" → "))}">${where}</p></div>
    <button data-action="close" aria-label="Close">${icon("close")}</button></div>
    <div class="step-search">${icon("search", 18)}<input type="search" placeholder="Search blocks and components" aria-label="Search blocks and components" aria-controls="step-results" autocomplete="off" autofocus>
      <span role="status" aria-atomic="true"></span></div>
    <div class="step-browser">
      <div id="step-results"></div>
      <div class="step-preview" aria-hidden="true">
        <div class="step-path">${neighbor(previous)}<div class="step-sample"></div>${neighbor(next)}</div>
        <div class="step-explain"></div>
      </div>
    </div>
    <div class="step-footer">
      <button class="btn" data-action="patterns">${icon("book")}Insert pattern</button>
      ${library.list().length ? '<button class="btn" data-action="reuse-child">Reuse subflow</button>' : ""}
      <span><kbd>↑</kbd><kbd>↓</kbd> Move <kbd>↵</kbd> Insert</span>
    </div>`

  function bind(dialog) {
    const input = dialog.querySelector("input")
    const results = dialog.querySelector("#step-results")
    const sample = dialog.querySelector(".step-sample")
    const explain = dialog.querySelector(".step-explain")
    const status = dialog.querySelector("[role=status]")
    let rows, current
    function highlight(row) {
      if (!row || current === row) return
      current?.removeAttribute("data-current")
      current = row
      row.dataset.current = ""
      const { label, kind, color, description, item } = choices[row.dataset.choice]
      const glyph = item ? "box" : kind
      sample.className = "step-sample " + color
      sample.innerHTML = `<span class="glyph">${icon(glyph, 20)}</span><b>${esc(label)}</b>`
      const type = types[kind]
      if (type?.lanes?.length) {
        const ending = type.join ?? type.close
        const { lists } = libraryBlock(kind)
        const paths = type.lanes.map((name, index) => {
          const first = lists[index]?.[0]
          return `<div><span>${esc(name)}</span>${first ? `<b>${esc(first.name)}</b>` : ""}</div>`
        })
        sample.innerHTML += `<div class="step-lanes">${paths.join("")}</div>${ending ? `<small>${esc(ending)}</small>` : ""}`
      }
      explain.innerHTML = `<strong>${esc(label)}</strong><p>${esc(description || "Reuse a saved set of steps.")}</p>`
    }
    function render() {
      const query = input.value.trim()
      const needle = normalize(query)
      const groups = new Map()
      choices.forEach(({ kind, label, color, description, group, item }, i) => {
        const words = normalize([label, kind, group, description].join(" "))
        if (!words.includes(needle) && !(item && matches(item, query))) return
        if (!groups.has(group)) groups.set(group, [])
        groups.get(group).push(`<button type="button" data-choice="${i}" class="step-choice ${color}" aria-description="${esc(description || "Reuse a saved set of steps.")}" data-kind="${kind}"${item ? ` data-component="${esc(item.id)}"` : ""}>
          <i>${icon(item ? "box" : kind, 18)}</i><span>${esc(label)}</span>${icon("plus", 16)}</button>`)
      })
      results.innerHTML = [...groups].map(([title, buttons]) =>
        `<section><h3>${esc(title)}</h3>${buttons.join("")}</section>`).join("")
      rows = [...results.querySelectorAll("button")]
      results.scrollTop = 0
      status.textContent = rows.length + (rows.length === 1 ? " match" : " matches")
      if (rows.length) {
        const action = document.createElement("span")
        action.className = "step-hint"
        action.textContent = `. Enter inserts ${rows[0].textContent.trim()}`
        status.append(action)
      }
      dialog.querySelector(".step-preview").hidden = !rows.length
      if (!rows.length) {
        results.innerHTML = `<div class="step-empty">${icon("search", 24)}<strong>No matching steps</strong><button class="btn">Clear search</button></div>`
        results.querySelector("button").onclick = () => { input.value = ""; render(); input.focus() }
      }
      highlight(rows[0])
    }
    input.oninput = render
    input.onfocus = () => {
      results.scrollTop = 0
      highlight(rows[0])
    }
    results.onfocusin = e => highlight(e.target.closest("[data-choice]"))
    results.onpointermove = e => {
      if (e.pointerType === "mouse" && !results.contains(document.activeElement)) highlight(e.target.closest("[data-choice]"))
    }
    input.onkeydown = results.onkeydown = event => {
      if (event.isComposing || event.altKey || event.metaKey || event.ctrlKey || !rows.length) return
      if (event.key === "Enter" && event.target === input) {
        event.preventDefault()
        // A pointer preview must never redirect the search shortcut.
        rows[0].click()
        return
      }
      if (!["ArrowUp", "ArrowDown"].includes(event.key)) return
      event.preventDefault()
      const index = rows.indexOf(event.target)
      const next = event.key === "ArrowDown" ? index + 1 : index < 0 ? rows.length - 1 : index - 1
      const target = rows[next] ?? input
      target.focus({ preventScroll: true })
      if (target !== input) target.scrollIntoView({ block: "nearest" })
    }
    render()
  }
  return { html, bind }
}

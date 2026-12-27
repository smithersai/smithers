// What an edit changed on one component instance, in the words its settings panel uses.
import { describeComponent } from "./components.mjs"
import { isSubflowRef, parseReference } from "./subflows.mjs"
import { settingsFor } from "./controls.mjs"
import { checkTypes } from "./checks.mjs"

function show(value, spec) {
  if (value === undefined) return ""
  if (typeof value === "boolean") return value ? "On" : "Off"
  return spec?.options?.find(option => option.value === value)?.label ?? String(value)
}

// Both path settings and slots contain named items, including nested lanes and
// evaluation checks. Keep positions so two identically named items stay distinct.
const titles = { text: "Instructions", threshold: "Passing score", drop: "Allowed drop" }
function compareItems(changes, field, label, before, after) {
  if (before === after) return
  if (Array.isArray(before) || Array.isArray(after)) {
    for (let i = 0; i < Math.max(before?.length ?? 0, after?.length ?? 0); i++) {
      const a = before?.[i], b = after?.[i]
      const name = b?.name || a?.name || "Lane"
      compareItems(changes, `${field}.${i}`, `${label} · ${i + 1}. ${name}`, a, b)
    }
  } else if ((before && typeof before === "object") || (after && typeof after === "object")) {
    for (const key of new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])) {
      const param = key === "value" && checkTypes[after?.kind ?? before?.kind]?.param
      const setting = settingsFor(after?.kind ?? before?.kind)[key]
      const title = param || setting?.label || titles[key] || key[0].toUpperCase() + key.slice(1)
      const path = Array.isArray(before?.[key] ?? after?.[key]) ? label : label + " · " + title
      const value = block => setting?.options?.[block?.[key]] ?? block?.[key]
      compareItems(changes, field + "." + key, path, value(before), value(after))
    }
  } else {
    changes.push({ field, label, before: show(before), after: show(after) })
  }
}

/** Field changes between two references, or null when either isn't an available component. */
export function componentChanges(before, after, load) {
  if (!isSubflowRef(before) || !isSubflowRef(after)) return null
  let was, now, old, next
  try {
    was = parseReference(before)
    now = parseReference(after)
    old = load(was.id)
    next = load(now.id)
  } catch { return null }
  if (!old?.component || !next?.component) return null
  old = describeComponent(was.id, old)
  next = describeComponent(now.id, next)
  const changes = []
  function compare(group, valueOf, suffix = "") {
    for (const key of new Set([...old[group], ...next[group]].map(item => item.key))) {
      const from = old[group].find(item => item.key === key), to = next[group].find(item => item.key === key)
      const a = valueOf(was, from, key), b = valueOf(now, to, key)
      if (JSON.stringify(a) === JSON.stringify(b)) continue
      const field = group + "." + key, label = (to ?? from).label + suffix
      if (Array.isArray(a) || Array.isArray(b)) compareItems(changes, field, label, a, b)
      else changes.push({ field, label, before: show(a, from), after: show(b, to) })
    }
  }
  if (was.id !== now.id) {
    changes.push({ field: "version", label: "version", before: `${old.name} v${old.version}`, after: `${next.name} v${next.version}` })
  }
  const quoted = key => key && "{{" + key + "}}"
  // An unset setting or slot uses the definition's own value, so show that value.
  compare("settings", (call, spec, key) => spec && (call.settings[key] ?? spec.default))
  compare("slots", (call, spec, key) => spec && (call.slots[key] ?? spec.contents))
  compare("inputs", (call, spec, key) => quoted(call.inputs.get(key)))
  compare("outputs", (call, spec, key) => quoted(call.outputs.get(key)), " output")
  return changes
}

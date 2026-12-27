// A declared default and the observable default diverge when the ceiling
// drops. Use the same observable value for evidence and review policy.
export function effective(values, key) {
  return key === "jobs" ? Math.min(values.jobs, values.ceiling) : values[key]
}

// Resolve the link by generator step on each view, never by line number.
// Only the two pinned clients use this single exported entry point shape.
export function bindings(ctx, rule) {
  const { core, id, book } = ctx
  const stack = core.current(book)
  const files = core.files(id, stack, !stack.length)
  const observed = effective(core.settings(id, stack), rule.key)
  const locations = files.map((group, index) => {
    const source = group.find((f) => f.id === "integration")
    const matches = source ? [...source.text.matchAll(/^export (?:async )?function (\w+)\s*\(/gm)] : []
    const profile = index === 0 ? "default" : id === "smithers" ? "serial" : "effect"
    if (matches.length !== 1) return { profile, missing: true }
    const [match] = matches
    const line = source.text.slice(0, match.index).split("\n").length
    return { profile, path: source.path, symbol: match[1], line, declaration: source.text.split("\n")[line - 1] }
  })
  return {
    key: rule.key,
    expected: rule.value,
    observed,
    locations,
    review: rule.value !== observed || locations.some((l) => l.missing)
  }
}

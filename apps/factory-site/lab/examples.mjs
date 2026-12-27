// Capture an expectation separately from implementation files. It can be
// challenged with the pinned original or any bounded setting mutation.
export function capture(ctx, key, profile = "default") {
  const { core, id, book } = ctx
  if (!Object.hasOwn(core.contracts[id], key)) throw Error("Choose an output")
  const values = core.settings(id, core.current(book))
  const name = core.contracts[id][key][0] + " · " + values[key]
  if (id === "tevm") {
    const steps =
      key === "chainId"
        ? [{ id: "chain", method: "eth_chainId", expect: "0x" + values.chainId.toString(16) }]
        : [
            { id: "start", method: "evm_snapshot", as: "initial" },
            { id: "mine", method: "evm_mine" },
            { id: "height", method: "eth_blockNumber", expect: "0x" + values.stride.toString(16) },
            { id: "rollback", method: "evm_revert", snapshot: "initial" },
            { id: "restored", method: "eth_blockNumber", expect: "0x0" }
          ]
    return { op: "save", name, profile, steps: steps.map((step) => ({ ...step, kind: "rpc" })) }
  }
  const tasks = Array.from({ length: 64 }, (_, index) => ({ id: "task" + index, value: index, deps: [] }))
  const explicit = key === "ceiling"
  const peak = profile === "serial" ? 1 : Math.min(explicit ? 64 : values.jobs, values.ceiling)
  const step = {
    id: "first",
    kind: "execute",
    tasks,
    key: "batch",
    ...(explicit ? { jobs: 64 } : {}),
    expect: { peak, hits: 0 }
  }
  return { op: "save", name, profile, steps: [step, { ...step, id: "repeat", expect: { hits: tasks.length } }] }
}
export function captureForm(ctx) {
  const options = Object.entries(ctx.core.contracts[ctx.id])
    .map(([key, [label]]) => `<option value="${key}">${ctx.esc(label)}</option>`)
    .join("")
  return `<section class="box"><div class="bar"><b>Capture current behavior</b></div>
    <div class="draft"><p>${ctx.id === "smithers" ? "Run 64 tasks, then repeat to check cache hits." : "Check chain identity or mine a batch and roll it back."}</p>
    <form data-op="capture"><label>Output<select name="key">${options}</select></label>
    <label>Profile<select name="profile"><option>default</option><option>${ctx.id === "smithers" ? "serial" : "effect"}</option></select></label>
    <button class="primary">Save &amp; run</button></form></div></section>`
}

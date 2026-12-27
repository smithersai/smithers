// No request text is ever interpolated into source. Templates only accept
// the bounded integers of the two public product contracts.
export const contracts = {
  smithers: {
    jobs: ["Default workers", 4, 64, "Independent tasks overlap on a small runner", 2],
    ceiling: ["Maximum workers", 64, 64, "A caller can exceed the runner’s concurrency budget", 2]
  },
  tevm: {
    chainId: ["Chain ID", 31337, 2147483647, "Wallet detects the wrong local network", 1337],
    stride: ["Blocks per mine", 1, 1000, "Mining one batch advances the chain by just one block", 2]
  }
}

function replaceOnce(text, old, next) {
  if (text.split(old).length !== 2) throw Error("Generator no longer matches its pinned input")
  return text.replace(old, () => next)
}

export function generate(id, variant, intent) {
  const settings = Object.fromEntries(
    Object.entries(contracts[id]).map(([key, [, base, max]]) => {
      const n = intent[key] ?? base
      if (!Number.isSafeInteger(n) || n < 1 || n > max) throw Error("Invalid " + key)
      return [key, n]
    })
  )
  const serial = variant.profile === "serial"
  const graph = id === "smithers"
  const actual = graph
    ? { jobs: serial ? 1 : Math.min(settings.jobs, settings.ceiling), ceiling: serial ? 1 : settings.ceiling }
    : settings
  return variant.steps.map(({ id: step, path, text }) => {
    switch (step) {
      case "rules":
        text = JSON.stringify(settings, null, 2) + "\n"
        break
      case "state":
        text = replaceOnce(replaceOnce(text, "state()", "state(stride=1)"), "height++", "height+=BigInt(stride)")
        break
      case "integration":
        if (!graph) text = replaceOnce(text, "const db=state()", "const db=state(settings.stride)")
        else if (!serial)
          text = replaceOnce(
            text,
            "const jobs=options.jobs??settings.jobs",
            'const requested=options.jobs??settings.jobs\n if(!Number.isSafeInteger(requested)||requested<1||requested>64)throw Error("Invalid concurrency")\n const jobs=Math.min(requested,settings.ceiling)'
          )
        break
      case "integration-doc":
        text +=
          "\n## Release contract\n\n" +
          (graph
            ? "Run " +
              actual.jobs +
              " tasks by default, with a hard ceiling of " +
              actual.ceiling +
              " even when requested explicitly."
            : "Report chain " + actual.chainId + " and advance " + actual.stride + " blocks per mine.") +
          "\n"
        break
      case "integration-test":
        text += graph
          ? `test("enforce the scheduling budget",async()=>{
 for(const [options,expected] of [[{},${actual.jobs}],[{jobs:64},${actual.ceiling}]]){
  let peak=0,n=0
  const root=mkdtempSync(resolve("budget-"))
  await execute(Array.from({length:64},(_,i)=>({id:String(i),version:"1",deps:[],run:async()=>{
   peak=Math.max(++n,peak);await Promise.resolve();n--;return i
  }})),root,options)
  assert.equal(peak,expected)
 }
})
`
          : `test("network and mining contract",async()=>{
 const client=createMemoryClient()
 const rpc=method=>client.request({method})
 assert.equal(await rpc("eth_chainId"),"${"0x" + actual.chainId.toString(16)}")
 await rpc("evm_mine")
 assert.equal(await rpc("eth_blockNumber"),"${"0x" + actual.stride.toString(16)}")
})
`
        break
    }
    return { id: step, path, text }
  })
}

// Each measurement drives the pinned public entry point. This is independent
// of the test text emitted into the downloadable workspace.
export async function exercise(profile, client, expected) {
  if ((profile === "default" && !client.execute) || profile === "effect") {
    const node = client.createMemoryClient()
    const call = (method, ...params) => node.request({ method, params })
    const chain = await call("eth_chainId")
    const snap = await call("evm_snapshot")
    await call("evm_mine")
    const height = await call("eth_blockNumber")
    await call("evm_revert", snap)
    const restored = await call("eth_blockNumber")
    return [
      ["eth_chainId", chain, "0x" + expected.chainId.toString(16)],
      ["evm_mine", height, "0x" + expected.stride.toString(16)],
      ["evm_revert", restored, "0x0"]
    ]
  }
  const checks = []
  for (const explicit of [false, true]) {
    let active = 0,
      peak = 0
    const nodes = Array.from({ length: 64 }, (_, i) => ({
      id: String(i),
      version: "1",
      deps: [],
      run: async () => {
        peak = Math.max(peak, ++active)
        await Promise.resolve()
        active--
        return i
      }
    }))
    nodes.push({
      id: "sum",
      version: "1",
      deps: nodes.map((t) => t.id),
      run: (values) => Object.values(values).reduce((a, b) => a + b, 0)
    })
    const run = () => client.execute(nodes, String(explicit), explicit ? { jobs: 64 } : {})
    const first = await run()
    checks.push([
      explicit ? "64 requested" : "Default workers",
      peak,
      profile === "serial" ? 1 : Math.min(explicit ? 64 : expected.jobs, expected.ceiling)
    ])
    if (!explicit) checks.push(["Join", first.values.sum, 2016], ["Warm task hits", (await run()).hits, 65])
  }
  return checks
}

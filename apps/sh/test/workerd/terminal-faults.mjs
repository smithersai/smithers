// The real Hub decides the request first. Only its reply to the guest is lost.
import { ShBoxObject as ProductionBox, ShHubObject as ProductionHub } from "./ShApi.js"
export { default } from "./ShApi.js"

export class ShHubObject extends ProductionHub {
  dropNextStatus = 0

  async fetch(request) {
    const path = new URL(request.url).pathname
    if (path === "/test/drop-next-commit-reply" && request.method === "POST") {
      this.dropNextStatus = Number(await request.text())
      if (![201, 400].includes(this.dropNextStatus)) return new Response(null, { status: 400 })
      return new Response(null, { status: 204 })
    }
    const result = await super.fetch(request)
    if (
      result.status === this.dropNextStatus &&
      request.method === "POST" &&
      (path.endsWith("/commits") || path.endsWith("/commits/verified-tree"))
    ) {
      this.dropNextStatus = 0
      return new Response(null, { status: 503 })
    }
    return result
  }
}

// Lifecycle fault injection is reachable only through this test's namespace handle.
export class ShBoxObject extends ProductionBox {
  constructor(ctx, env) {
    super(ctx, env)
    this.provider = ctx.container
    this.startProvider = this.provider.start.bind(this.provider)
  }

  async fetch(request) {
    const path = new URL(request.url).pathname
    if (path === "/test/defer-next-start" && request.method === "POST") {
      if (this.provider.running || this.deferredStart) return new Response(null, { status: 409 })
      this.provider.start = (options) => {
        this.deferredStart = () => this.startProvider(options)
        this.provider.start = this.startProvider
        throw new Error("Provider start acknowledgment unavailable")
      }
      return new Response(null, { status: 204 })
    }
    if (path === "/test/complete-start" && request.method === "POST") {
      if (!this.deferredStart) return new Response(null, { status: 409 })
      await this.deferredStart()
      this.deferredStart = undefined
      return Response.json({ running: this.provider.running })
    }
    if (path === "/test/lose-stopped-observation" && request.method === "POST") {
      const provider = this.provider
      if (!provider.running) return new Response(null, { status: 409 })
      const snapshot = provider.snapshotContainer.bind(provider)
      provider.snapshotContainer = async (options) => {
        const receipt = await snapshot(options)
        this.capturedSnapshotId = receipt.id
        provider.snapshotContainer = snapshot
        return receipt
      }
      const signal = provider.signal.bind(provider)
      const inspect = provider.inspect.bind(provider)
      provider.signal = (value) => {
        provider.signal = signal
        const result = signal(value)
        provider.inspect = async () => {
          const observation = await inspect()
          if (observation === null) {
            provider.inspect = inspect
            throw new Error("Stop observation unavailable")
          }
          return observation
        }
        return result
      }
      return new Response(null, { status: 204 })
    }
    if (path === "/test/observed-snapshot" && request.method === "POST") {
      return this.capturedSnapshotId ? Response.json({ id: this.capturedSnapshotId }) : new Response(null, { status: 404 })
    }
    if (path === "/test/evict" && request.method === "POST") {
      if (!this.provider.running) return new Response(null, { status: 409 })
      await this.provider.destroy()
      return Response.json({ running: this.provider.running, info: await this.provider.inspect() })
    }
    return super.fetch(request)
  }
}

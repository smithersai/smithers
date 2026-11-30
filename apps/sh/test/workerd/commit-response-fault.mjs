// The real Hub decides the request first. Only its reply to the guest is lost.
import { ShHubObject as ProductionHub } from "./ShApi.js"
export { default, ShBoxObject } from "./ShApi.js"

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

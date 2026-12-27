import { describe, expect, it } from "vitest"
import { shWorkerDomain } from "../infra/Domain.ts"

describe("shWorkerDomain", () => {
  it("returns the bare hostname when no redirects are configured", () => {
    expect(shWorkerDomain("smithers.sh", [])).toBe("smithers.sh")
  })

  it("returns a structured domain object when exactly one redirect is configured", () => {
    expect(shWorkerDomain("smithers.sh", ["www.smithers.sh"])).toEqual({
      name: "smithers.sh",
      redirects: ["www.smithers.sh"],
    })
  })

  it("returns a structured domain object preserving redirect order when redirects are present", () => {
    expect(shWorkerDomain("smithers.sh", ["www.smithers.sh", "app.smithers.sh"])).toEqual({
      name: "smithers.sh",
      redirects: ["www.smithers.sh", "app.smithers.sh"],
    })
  })
})

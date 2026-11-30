import { describe, expect, it } from "vitest"
import { verifiedSfsGeneration } from "../worker/SfsStopCheckpoint.ts"

describe("SFS Stop checkpoint identity", () => {
  const native = [{ sandboxId: "fork", hydratedOk: true }, { generation: 7 }, { repoId: "org/repo", baseCommitId: "base" }]
  const remote = { sandboxId: "fork", generation: 7, mounts: [{ repoId: "org/repo", baseCommitId: "base" }] }
  it("accepts only independently matching pinned metadata", () => {
    expect(verifiedSfsGeneration(native, remote, "fork", "org/repo")).toBe(7)
    for (const faulty of [null, {}, { ...remote, sandboxId: "other" }, { ...remote, generation: 8 }, { ...remote, mounts: [] }, { ...remote, mounts: [{ repoId: "org/repo", baseCommitId: "newer" }] }]) {
      expect(verifiedSfsGeneration(native, faulty, "fork", "org/repo")).toBeUndefined()
    }
  })
  it("rejects unhydrated, malformed and cross-scope native receipts", () => {
    for (const faulty of [[], [null, null, null], [{ sandboxId: "fork", hydratedOk: false }, native[1], native[2]], [native[0], { generation: -1 }, native[2]]]) {
      expect(verifiedSfsGeneration(faulty, remote, "fork", "org/repo")).toBeUndefined()
    }
    expect(verifiedSfsGeneration(native, remote, "other", "org/repo")).toBeUndefined()
    expect(verifiedSfsGeneration(native, remote, "fork", "different/repo")).toBeUndefined()
  })
})

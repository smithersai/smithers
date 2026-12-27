/**
 * Compare installed bytes across CI shards without disclosing paths or
 * environment values. These diagnostics never participate in cache lookup.
 *
 * @since 1.0.0
 */

import { createHash } from "node:crypto"
import type * as Planner from "../Planner.ts"

const object = (item: unknown): item is Record<string, unknown> =>
  item !== null && typeof item === "object" && !Array.isArray(item)

const fingerprint = (digests: Array<string>) => createHash("sha256").update(digests.sort().join("")).digest("hex")

/**
 * Project only the recognized file digests from the plan that supplied
 * this result's key. Replanning and runtime key changes can break the
 * correspondence, in which case there is no evidence to attach.
 *
 * @category diagnostics
 * @since 1.0.0
 */
export const shardInputs = (
  target: Pick<Planner.PlannedTarget, "keyMaterial" | "keyPreview"> | undefined,
  key: string
) => {
  if (!target || target.keyPreview !== key) return undefined
  const inputs = target.keyMaterial.inputs
  if (!object(inputs) || !Array.isArray(inputs.toolchain)) return undefined
  const root: Array<string> = []
  const packages: Array<string> = []
  const tools: Array<string> = []
  const commands: Array<string> = []
  const add = (item: unknown, group: Array<string>) => {
    if (!object(item) || item._tag !== "Executable") return true
    if (typeof item.digest !== "string" || !/^[a-f0-9]{64}$/.test(item.digest)) return false
    group.push(item.digest)
    return true
  }
  for (const item of inputs.toolchain) {
    if (object(item) && item._tag === "InstalledTree") {
      if (typeof item.digest !== "string" || !/^[a-f0-9]{64}$/.test(item.digest)) return undefined
      const group = item.path === "node_modules" ? root : packages
      group.push(item.digest)
    } else if (!add(item, tools)) return undefined
  }
  if (object(inputs.execution) && Array.isArray(inputs.execution.executable)) {
    for (const item of inputs.execution.executable) {
      if (!add(item, commands)) return undefined
    }
  }
  if (root.length + packages.length + tools.length + commands.length === 0) return undefined
  return {
    root: fingerprint(root),
    packages: fingerprint(packages),
    tools: fingerprint(tools),
    commands: fingerprint(commands)
  }
}

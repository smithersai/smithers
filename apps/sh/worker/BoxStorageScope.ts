import { canonicalSlug } from "../src/protocol/Repository.ts"
import type { Sandbox } from "../src/protocol/Schemas.ts"
import { deriveCitcHubSecret } from "./CitcBridge.ts"
import { signAuthToken } from "./citc/Auth.ts"
import type { SandboxExecutionDescriptor } from "./SandboxExecution.ts"

export const BOX_STORAGE_SANDBOX = "shStorageSandbox"
export const BOX_STORAGE_ACTOR = "shStorageActor"
export const BOX_STORAGE_REPOS = "shStorageRepos"

export const executionDescriptor = (value: unknown): SandboxExecutionDescriptor | undefined => {
  if (!value || typeof value !== "object") return undefined
  const data = value as Partial<SandboxExecutionDescriptor>
  if (typeof data.sandboxId !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(data.sandboxId) ||
      typeof data.actor !== "string" || !/^[A-Za-z0-9._@:-]{1,128}$/.test(data.actor) ||
      !Array.isArray(data.repoIds) || data.repoIds.length > 1 ||
      !data.repoIds.every((repo) => typeof repo === "string" && /^[a-z0-9-]+\/[a-z0-9._-]+$/.test(repo))) return undefined
  return Object.freeze({ sandboxId: data.sandboxId, actor: data.actor, repoIds: Object.freeze([...data.repoIds]) })
}

/** Binds once from trusted storage provenance; WebSocket attendees never select a storage actor. */
export class BoxStorageIdentity {
  #binding: SandboxExecutionDescriptor | undefined
  bind(sandbox: Sandbox, value: unknown): boolean {
    const next = executionDescriptor(value)
    const slug = sandbox.repo ? canonicalSlug(sandbox.repo.org, sandbox.repo.repo) : undefined
    if (sandbox.repo && !slug) return false
    const repoIds = slug ? [slug] : []
    if (!next || next.sandboxId !== sandbox.id || JSON.stringify(next.repoIds) !== JSON.stringify(repoIds)) return false
    if (this.#binding) return this.#binding.sandboxId === next.sandboxId && this.#binding.actor === next.actor &&
      JSON.stringify(this.#binding.repoIds) === JSON.stringify(next.repoIds)
    this.#binding = next
    return true
  }
  get binding(): SandboxExecutionDescriptor | undefined { return this.#binding }
}

export const executionProps = (binding: SandboxExecutionDescriptor): Record<string, string> => ({
  [BOX_STORAGE_SANDBOX]: binding.sandboxId,
  [BOX_STORAGE_ACTOR]: binding.actor,
  [BOX_STORAGE_REPOS]: JSON.stringify(binding.repoIds),
})

export const storageBoundaryKey = (binding: SandboxExecutionDescriptor): string =>
  JSON.stringify({ version: 2, ...binding })

export const storageBoundaryDecision = (
  previous: unknown,
  running: boolean,
  binding: SandboxExecutionDescriptor,
): "ready" | "initialize" | "migration-required" =>
  previous === storageBoundaryKey(binding) ? "ready" : running ? "migration-required" : "initialize"

export const executionFromProps = (props: Readonly<Record<string, unknown>>): SandboxExecutionDescriptor | undefined => {
  try {
    return executionDescriptor({ sandboxId: props[BOX_STORAGE_SANDBOX], actor: props[BOX_STORAGE_ACTOR],
      repoIds: JSON.parse(String(props[BOX_STORAGE_REPOS])) })
  } catch { return undefined }
}

/** Only the trusted intercept invokes this; no bearer or person's credential enters the container. */
export const delegateStorageRequest = (
  request: Request,
  binding: SandboxExecutionDescriptor,
  sessionSecret: string,
  nowMs = Date.now(),
): Request | undefined => {
  const path = new URL(request.url).pathname
  if (!path.startsWith("/v1/") && !path.startsWith("/api/hub/v1/")) return undefined
  const headers = new Headers(request.headers)
  headers.delete("cookie")
  headers.delete("x-smithers-actor")
  headers.delete("x-smithers-execution")
  headers.set("authorization", `Bearer ${signAuthToken(deriveCitcHubSecret(sessionSecret), {
    actor: binding.actor, sandbox: binding.sandboxId, repos: binding.repoIds, iatMs: nowMs, expMs: nowMs + 60_000,
  })}`)
  return new Request(request, { headers })
}

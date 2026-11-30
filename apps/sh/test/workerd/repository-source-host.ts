import { Effect } from "effect"
import type { ObjectDatabase } from "@smthrs/platform-cloudflare"
import { makeCloudflareRepositorySourceOperations } from "../../worker/CloudflareRepositorySourceFlowHost.vibe"
import { makeDurableObjectHubStore } from "../../worker/HubObject.ts"
interface State { id: { toString(): string }; storage: ObjectDatabase.Storage & { get<A>(key:string): Promise<A|undefined>; put(key:string,value:unknown):Promise<void>; sync():Promise<void>; transactionSync<A>(body:()=>A):A }; abort(reason:string):never }
const input = { operationId: "source", actorId: "person", actorLogin: "person", owner: "fixture", repo: "source" }
const pin = { owner: "fixture", repo: "source", defaultBranch: "main", commitSha: "commit-a", treeSha: "tree-a" }
const entries = ["one", "two"].map((path) => ({ path, sha: `oid-${path}`, mode: "100644" as const, size: 7 }))
const receipt = { repoId: "repo", canonicalRepo: "fixture/source", defaultBranch: "main", sourceCommitOid: pin.commitSha, gitTreeOid: pin.treeSha, commitId: "bootstrap", manifestSha256: "manifest" }
export class Local {
  readonly state: State
  readonly operations
  readonly incarnation = crypto.randomUUID()
  constructor(state: State) {
    this.state = state
    const store = makeDurableObjectHubStore(state.storage.sql, (body) => state.storage.transactionSync(body))
    const count = async (key: string) => { const next = (await state.storage.get<number>(key) ?? 0) + 1; await state.storage.put(key, next); return next }
    this.operations = Effect.runPromise(makeCloudflareRepositorySourceOperations(state.id.toString(), state.storage, store.journal, {
      pin: () => Effect.promise(async () => { await count("pins"); return pin }),
      enumerate: () => Effect.promise(async () => { await count("enumerations"); return entries }),
      stage: (_input, _pin, entry) => Effect.promise(async () => {
        const attempts = await count(`stage-${entry.path}`)
        if (entry.path === "two" && attempts === 1) { await state.storage.put("before", this.incarnation); await state.storage.sync(); state.abort("fixture interruption while staging") }
        return { path: entry.path, kind: "file" as const, mode: 0o100644, size: 7, sha256: `digest-${entry.path}` }
      }),
      finalize: () => Effect.promise(async () => { await count("finalizes"); await state.storage.put("after", this.incarnation); return receipt }),
    }))
  }
  async fetch(request: Request) {
    if (new URL(request.url).pathname === "/report") return Response.json({ pins: await this.state.storage.get("pins"), enumerations: await this.state.storage.get("enumerations"), one: await this.state.storage.get("stage-one"), two: await this.state.storage.get("stage-two"), finalizes: await this.state.storage.get("finalizes"), before: await this.state.storage.get("before"), after: await this.state.storage.get("after") })
    return Response.json(await Effect.runPromise((await this.operations).import(input)))
  }
}
export default { fetch(request: Request, env: { LOCAL: { idFromName(name:string):unknown; get(id:unknown): { fetch(request:Request):Promise<Response> } } }) { return env.LOCAL.get(env.LOCAL.idFromName("fixture")).fetch(request) } }

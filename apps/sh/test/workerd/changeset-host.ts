import type { ChangesetOperations } from "../../worker/ChangesetService.ts"
import type { ObjectDatabase } from "@smthrs/platform-cloudflare"
import { Effect } from "effect"
import { makeCloudflareChangesetOperations } from "../../worker/CloudflareChangesetFlowHost.vibe"
import { makeDoSqlExecutor } from "../../worker/citc/DoSqlMetadata.ts"
import { makeDurableObjectHubStore } from "../../worker/HubObject.ts"

const input = { user: { id: "gh:1", login: "fixture", avatarUrl: "", role: "maintainer" as const }, changesetId: "change", operationId: "land-change", snapshot: { snapshotId: "snapshot", repoId: "fixture", sandboxId: "sandbox", sourceRef: "feature", baseCommitId: "base", headCommitId: "head" } }
const receipt = { operationId: input.operationId, repoId: "fixture", snapshotId: "snapshot", sandboxId: "sandbox", baseCommitId: "base", headCommitId: "head", previousMainCommitId: "base", landedCommitId: "landed", gitTreeOid: "tree", manifestSha256: "manifest" }
interface State { id: { toString(): string }; storage: ObjectDatabase.Storage & { get<A>(key:string): Promise<A|undefined>; put(key:string,value:unknown):Promise<void>; sync():Promise<void>; transactionSync<A>(body:()=>A):A }; abort(reason:string):never }
export class Local {
  readonly state: State
  readonly incarnation = crypto.randomUUID()
  readonly operations: Promise<ChangesetOperations>
  constructor(state: State) {
    this.state = state
    const metadata = makeDoSqlExecutor(state.storage.sql)
    const store = makeDurableObjectHubStore(state.storage.sql, (body) => state.storage.transactionSync(body))
    this.operations = Effect.runPromise(makeCloudflareChangesetOperations(state.id.toString(), state.storage, store.journal, {
      capture: () => Effect.succeed(input.snapshot),
      land: () => Effect.promise(async () => {
        await state.storage.put("lands", (await state.storage.get<number>("lands") ?? 0) + 1)
        await state.storage.put("before", this.incarnation)
        await metadata.createIfAbsent("fixture", "main", "base")
        const saved = await metadata.atomic({
          checks: [{ namespace: "fixture", key: "main", expectedJson: "base" }, { namespace: "fixture", key: "receipt", expectedJson: undefined }],
          writes: [{ namespace: "fixture", key: "main", valueJson: receipt.landedCommitId }, { namespace: "fixture", key: "receipt", valueJson: JSON.stringify(receipt) }],
        })
        if (!saved) throw new Error("fixture landing transaction refused")
        const refused = await metadata.atomic({
          checks: [{ namespace: "fixture", key: "main", expectedJson: "base" }],
          writes: [{ namespace: "fixture", key: "main", valueJson: "wrong" }, { namespace: "fixture", key: "unexpected", valueJson: "wrong" }],
        })
        await state.storage.put("conditionRefused", !refused)
        return JSON.parse((await metadata.get("fixture", "receipt"))!) as typeof receipt
      }),
      finalize: () => Effect.promise(async () => {
        const attempts = (await state.storage.get<number>("finalizes") ?? 0) + 1
        await state.storage.put("finalizes", attempts)
        if (attempts === 1) { await state.storage.sync(); state.abort("fixture crash before finalize") }
        await state.storage.put("after", this.incarnation)
      }),
    }))
  }
  async fetch(request: Request) {
    if (new URL(request.url).pathname === "/report") return Response.json({ lands: await this.state.storage.get("lands"), finalizes: await this.state.storage.get("finalizes"), before: await this.state.storage.get("before"), after: await this.state.storage.get("after"), conditionRefused: await this.state.storage.get("conditionRefused"), metadata: this.state.storage.sql.exec("SELECT k, value_json FROM citc_kv WHERE ns = ? ORDER BY k", "fixture").toArray(), rows: this.state.storage.sql.exec("SELECT run_id, status FROM flows_runs").toArray() })
    return Response.json(await Effect.runPromise((await this.operations).merge(input)))
  }
}
export default { fetch(request: Request, env: { LOCAL: { idFromName(name:string):unknown; get(id:unknown): { fetch(request:Request):Promise<Response> } } }) { return env.LOCAL.get(env.LOCAL.idFromName("fixture")).fetch(request) } }

import { Effect, Layer, ManagedRuntime } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import type { ObjectDatabase } from "@smthrs/platform-cloudflare";
import { makeCloudflareRepositorySourceOperations } from "../../worker/CloudflareRepositorySourceFlowHost.vibe";
import { makeDurableObjectHubStore } from "../../worker/HubObject.ts";
import { repositoryAdmission } from "../../worker/RepositoryAdmission.ts";
import { repositorySources } from "../../worker/RepositorySource.ts";
import { make } from "../../worker/PublicSource.ts";
import { Hub, HubLive, MetadataStoreSql, ObjectStoreR2, type R2BucketBinding } from "../../worker/citc/index.ts";
import { makeDoSqlExecutor } from "../../worker/citc/DoSqlMetadata.ts";
interface State {
    id: {
        toString(): string;
    };
    storage: ObjectDatabase.Storage & {
        transactionSync<A>(body: () => A): A;
    };
}
interface Env {
    BLOBS: R2BucketBinding;
    UPSTREAM: string;
    LOCAL: {
        idFromName(name: string): unknown;
        get(id: unknown): {
            fetch(request: Request): Promise<Response>;
        };
    };
}
const user = { id: "person", login: "operator", avatarUrl: "", role: "maintainer" as const };
export class Local {
    readonly ready;
    constructor(state: State, env: Env) {
        this.ready = (async () => {
            const runtime = ManagedRuntime.make(HubLive.pipe(Layer.provide(Layer.mergeAll(ObjectStoreR2(env.BLOBS), MetadataStoreSql(makeDoSqlExecutor(state.storage.sql))))));
            const raw = await runtime.runPromise(Hub);
            const transport = HttpClient.make(request => Effect.tryPromise({ try: async () => {
                    const url = new URL(request.url);
                    if (url.origin !== "https://api.github.com")
                        throw new Error("Fixture source origin changed");
                    return HttpClientResponse.fromWeb(request, await fetch(env.UPSTREAM + url.pathname + url.search, { headers: request.headers }));
                }, catch: error => error as never }));
            const reader = await Effect.runPromise(make().pipe(Effect.provideService(HttpClient.HttpClient, transport)));
            const store = makeDurableObjectHubStore(state.storage.sql, body => state.storage.transactionSync(body));
            const source = await runtime.runPromise(repositorySources(store.journal, repositoryAdmission("fixture/scale", new Set(["operator"])), reader));
            const operations = await Effect.runPromise(makeCloudflareRepositorySourceOperations(state.id.toString(), state.storage, store.journal, source.callbacks));
            return { raw, sources: source.connect(operations) };
        })();
    }
    async fetch(request: Request) {
        const { raw, sources } = await this.ready;
        const path = new URL(request.url).pathname;
        if (path === "/add")
            return Response.json(await Effect.runPromise(sources.request(user, "fixture/scale")), { status: 202 });
        if (path === "/launch")
            return Response.json(await Effect.runPromise(sources.launch(user, "fixture/scale", (await request.json() as {
                requestId: string;
            }).requestId)));
        const receipt = await Effect.runPromise(raw.getSourceSnapshot("operator", "fixture/scale"));
        if (!receipt)
            return Response.json({ error: "not_installed" }, { status: 404 });
        const entries = await Effect.runPromise(raw.getTree("operator", "fixture/scale", receipt.commitId));
        if (path === "/file")
            return new Response(new Uint8Array(await Effect.runPromise(raw.getBlob("operator", entries.find(e => e.path === "d02/f002")!.sha256))));
        return Response.json({ receipt, entries });
    }
}
export default { fetch(request: Request, env: Env) { return env.LOCAL.get(env.LOCAL.idFromName("scale")).fetch(request); } };

import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { Miniflare } from "miniflare";
import vibelang from "vibelang-unplugin/esbuild";
import { describe, expect, it } from "vitest";
const hash = (kind: string, bytes: Uint8Array) => createHash("sha1").update(`${kind} ${bytes.length}\0`).update(bytes).digest("hex");
const tree = (entries: Array<{
    path: string;
    mode: string;
    sha: string;
}>) => Buffer.concat([...entries].sort((a, b) => Buffer.compare(Buffer.from(a.path + (a.mode === "040000" ? "/" : "")), Buffer.from(b.path + (b.mode === "040000" ? "/" : "")))).flatMap(e => [Buffer.from(`${e.mode === "040000" ? "40000" : e.mode} ${e.path}\0`), Buffer.from(e.sha, "hex")]));
/** Generates payloads at runtime; no large blobs or repository code in source. */
function snapshot(count = 100, directories = 32, totalBytes = 4 * 1024 * 1024) {
    const target = Buffer.from("../d01/f001");
    const regularFiles = count - Math.ceil(count / 10);
    const remainderFiles = regularFiles - 1;
    const remaining = totalBytes - Math.ceil(count / 10) * target.length - 1024 * 1024;
    let regular = 0;
    const files = Array.from({ length: count }, (_, i) => {
        const symlink = i % 10 === 0;
        const ordinal = symlink ? -1 : regular++;
        const size = symlink ? target.length : ordinal === 0 ? 1024 * 1024 : Math.floor(remaining / remainderFiles) + (ordinal <= remaining % remainderFiles ? 1 : 0);
        const bytes = symlink ? target : Buffer.from(Array.from({ length: size }, (_, j) => (i + j) % 251));
        return { path: `d${String(i % directories).padStart(2, "0")}/f${String(i).padStart(3, "0")}`, mode: symlink ? "120000" : i % 3 === 0 ? "100755" : "100644", sha: hash("blob", bytes), type: "blob", size: bytes.length, bytes };
    });
    const dirs = Array.from({ length: directories }, (_, i) => {
        const path = `d${String(i).padStart(2, "0")}`;
        return { path, mode: "040000", sha: hash("tree", tree(files.filter(f => f.path.startsWith(path + "/")).map(f => ({ ...f, path: f.path.slice(path.length + 1) })))), type: "tree" };
    });
    return { files, entries: [...dirs, ...files.map(({ bytes, ...entry }) => entry)], treeSha: hash("tree", tree(dirs)) };
}
describe.skipIf(process.env.FLOWS_WORKERD_SMOKE !== "1")("public source measured workerd acceptance", () => {
    it("installs100 files across32 directories with4MiB literal data through HTTP, durable SQL and R2", async () => {
        const fixture = snapshot();
        expect(fixture.files.reduce((n, f) => n + f.size, 0)).toBe(4 * 1024 * 1024);
        const seen: string[] = [];
        const server = createServer((req, res) => {
            expect(req.headers.authorization).toBeUndefined();
            expect(req.headers.cookie).toBeUndefined();
            const url = new URL(req.url!, "http://fixture");
            seen.push(url.pathname);
            res.setHeader("content-type", "application/json");
            if (url.pathname === "/repos/fixture/scale")
                return res.end(JSON.stringify({ private: false, full_name: "fixture/scale", default_branch: "main" }));
            if (url.pathname.includes("/branches/"))
                return res.end(JSON.stringify({ name: "main", commit: { sha: "a".repeat(40), commit: { tree: { sha: fixture.treeSha } } } }));
            if (url.pathname.includes("/git/trees/"))
                return res.end(JSON.stringify({ sha: fixture.treeSha, truncated: false, tree: fixture.entries }));
            const file = fixture.files.find(f => url.pathname.endsWith(f.sha));
            if (!file) {
                res.statusCode = 404;
                return res.end("{}");
            }
            return res.end(JSON.stringify({ sha: file.sha, size: file.size, encoding: "base64", content: file.bytes.toString("base64") }));
        });
        await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
        let worker: Miniflare | undefined;
        try {
            const bundle = await build({ plugins: [vibelang()], entryPoints: [fileURLToPath(new URL("./workerd/repository-source-scale.ts", import.meta.url))], bundle: true, write: false, format: "esm", platform: "browser", target: "es2022", conditions: ["workerd", "worker", "browser"], external: ["node:*", "cloudflare:*"], logLevel: "silent" });
            worker = new Miniflare({ workers: [{ config: { name: "fixture", compatibilityDate: "2026-10-01", compatibilityFlags: ["nodejs_compat"], manifest: { mainModule: "worker.js", modules: { "worker.js": { type: "esm", contents: bundle.outputFiles[0]!.text } } }, env: { LOCAL: { type: "durable-object", worker: "fixture", exportName: "Local" }, BLOBS: { type: "r2", name: "source-fixture" }, UPSTREAM: { type: "text", value: `http://127.0.0.1:${(server.address() as {
                                        port: number;
                                    }).port}` } }, exports: { Local: { type: "durable-object", storage: "sqlite" } } } }] });
            const accepted = await worker.dispatchFetch("http://fixture/add");
            expect(accepted.status).toBe(202);
            const status = await accepted.json() as {
                requestId: string;
            };
            expect(seen).toEqual([]);
            const launch = await worker.dispatchFetch("http://fixture/launch", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ requestId: status.requestId }) });
            expect(launch.status, await launch.clone().text()).toBe(200);
            expect(await launch.json()).toMatchObject({ state: "ready", sourceCommitOid: "a".repeat(40) });
            const reportResponse = await worker.dispatchFetch("http://fixture/report");
            expect(reportResponse.status).toBe(200);
            const report = await reportResponse.json() as {
                receipt: {
                    gitTreeOid: string;
                    sourceCommitOid: string;
                };
                entries: Array<{
                    path: string;
                    mode: number;
                    kind: string;
                    size: number;
                    sha256: string;
                    target?: string;
                }>;
            };
            expect(report.receipt).toMatchObject({ gitTreeOid: fixture.treeSha, sourceCommitOid: "a".repeat(40) });
            expect(report.entries.filter(e => e.kind !== "dir")).toHaveLength(100);
            expect(report.entries.filter(e => e.kind === "dir")).toHaveLength(32);
            for (const file of fixture.files) {
                const installed = report.entries.find(e => e.path === file.path)!;
                expect(installed).toMatchObject({ size: file.size, mode: file.mode === "120000" ? 0o120777 : parseInt(file.mode, 8) });
                if (file.mode === "120000")
                    expect(installed.target).toBe(file.bytes.toString());
                else
                    expect(installed.sha256).toBe(createHash("sha256").update(file.bytes).digest("hex"));
            }
            const literal = await worker.dispatchFetch("http://fixture/file");
            expect(literal.status).toBe(200);
            expect(Buffer.from(await literal.arrayBuffer())).toEqual(fixture.files[2]!.bytes);
            expect(seen.filter(p => p.includes("/git/blobs/"))).toHaveLength(100);
        }
        finally {
            await worker?.dispose();
            await new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve()));
        }
    }, 180000);
});

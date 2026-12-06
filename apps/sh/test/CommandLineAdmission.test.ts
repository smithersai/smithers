import { execFile } from "node:child_process"
import { createServer } from "node:http"
import { once } from "node:events"
import { fileURLToPath } from "node:url"
import { expect, it } from "vitest"

it("refuses an unknown action or malformed repository before opening any workspace", async () => {
  const requests: Array<{ path: string | undefined; method: string | undefined; payload: unknown }> = []
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(Buffer.from(chunk))
    const body = Buffer.concat(chunks).toString()
    requests.push({ method: request.method, path: request.url, payload: body ? JSON.parse(body) : null })
    response.writeHead(400).end("{}")
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  try {
    const address = server.address()
    if (!address || typeof address === "string") throw new Error("Missing fixture address")
    const url = `http://127.0.0.1:${address.port}`
    const sentinel = "synthetic-cli-test-credential"
    const run = async (args: string[]) => {
      const result = await new Promise<{ code: number | string; output: string }>((resolve) => {
        execFile(process.execPath, ["--import=vibelang/register", "src/cli/main.ts", ...args, "--url", url], {
          cwd: fileURLToPath(new URL("../", import.meta.url)), timeout: 10_000,
          env: { ...process.env, SMITHERS_TOKEN: sentinel },
        }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, output: stdout + stderr }))
      })
      expect(result.output.includes(sentinel)).toBe(false)
      return result.code
    }
    const refusedCases: Array<string[]> = [
      ["add", "acme/demo"], ["unknown"], ["attach", "--repo"], ["attach", "--repo", "acme"],
      ["attach", "--repo", "acme/demo/extra"], ["ls", "--repo", "acme"], ["attach", "--reop", "acme/demo"],
      ["attach", "--repo", "acme/.."], ["attach", "--repo", "ac me/demo"],
      ["attach", "--sandbox", "id", "--repo", "bad"], ["attach", "--branch", "acme/demo"],
      ["attach", "--repo", "acme/one", "--repo=acme/two"],
      ["attach", "--sandbox", "one", "--sandbox", "two"], ["attach", "--sandbox", ""],
      ["attach", "--sandbox=   "], ["attach", "acme/one", "--repo", "acme/two"],
      ["attach", "acme/one", "acme/two"], ["attach", "--sandbox", "id", "acme/demo"],
      ["attach", "--token", sentinel, "--bad-option"],
    ]
    for (let i = 0; i < refusedCases.length; i += 4) {
      const codes = await Promise.all(refusedCases.slice(i, i + 4).map((args) => run(args)))
      expect(codes).toEqual(refusedCases.slice(i, i + 4).map(() => 1))
      expect(requests).toEqual([])
    }
    // The fixture rejects valid requests after recording the intended target.
    expect(await run([])).toBe(1)
    expect(await run(["attach", "--repo=acme/demo"])).toBe(1)
    expect(await run(["attach", "Acme/Other.git"])).toBe(1)
    expect(requests).toEqual([
      { method: "POST", path: "/api/sandboxes/open", payload: { kind: "empty" } },
      { method: "POST", path: "/api/sandboxes/open", payload: { kind: "repo", org: "acme", repo: "demo" } },
      { method: "POST", path: "/api/sandboxes/open", payload: { kind: "repo", org: "acme", repo: "other" } },
    ])
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  }
}, 30_000)

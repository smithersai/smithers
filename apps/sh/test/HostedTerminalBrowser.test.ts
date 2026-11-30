import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { createHash, randomUUID } from "node:crypto"
import { fileURLToPath } from "node:url"
import { chromium, expect as see } from "@playwright/test"
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Miniflare } from "miniflare"
import { createServer } from "vite"
import { expect, it } from "vitest"

// Exercise the actual Alchemy Worker and both Durable Objects through the browser.
it.skipIf(process.env.SH_CONTAINER_BROWSER_TEST !== "1")(
  "Chromium reattaches to the same hosted PTY and streams before command completion",
  async () => {
    const image = process.env.SH_TEST_CONTAINER_IMAGE ?? "smithers-sh-pty-test:local"
    const docker = (args: string[]) => execFileSync("docker", args, { encoding: "utf8" }).trim()
    docker(["image", "inspect", "--format", "{{.Id}}", image])
    const socketPath = docker(["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"])
    const root = fileURLToPath(new URL("../", import.meta.url))
    const worker = `sh-pty-${randomUUID()}`
    const liveImport = process.env.SH_LIVE_PUBLIC_IMPORT === "1"
    const slug = liveImport ? "smithersai/hub" : "e2e/terminal"
    const built = await mkdtemp(join(tmpdir(), "sh-pty-worker-"))
    let mf: Miniflare | undefined
    let vite: Awaited<ReturnType<typeof createServer>> | undefined
    const snapshotImages = new Set<string>()
    const browser = await chromium.launch({ headless: true })
    try {
      execFileSync(process.execPath, [join(root, "test/workerd/build-terminal-worker.mjs"), built], {
        cwd: root,
        maxBuffer: 1024 * 1024,
        timeout: 60_000,
      })
      const modules = Object.fromEntries(
        await Promise.all(
          (await readdir(built)).map(
            async (name) =>
              [name, { type: "esm" as const, contents: await readFile(join(built, name), "utf8") }] as const,
          ),
        ),
      )
      mf = new Miniflare({
        containerEngine: {
          localDocker: {
            socketPath,
            containerEgressInterceptorImage:
              "cloudflare/proxy-everything:3cb1195@sha256:0ef6716c52430096900b150d84a3302057d6cd2319dae7987128c85d0733e3c8",
          },
        },
        workers: [
          {
            config: {
              name: worker,
              compatibilityDate: "2026-10-01",
              compatibilityFlags: ["nodejs_compat", "enable_request_signal"],
              manifest: { mainModule: "ShApi.js", modules },
              env: {
                ShHubObject: { type: "durable-object", worker, exportName: "ShHubObject" },
                ShBoxObject: { type: "durable-object", worker, exportName: "ShBoxObject" },
                ShBlobs: { type: "r2", name: "test-blobs" },
                SESSION_SECRET: { type: "text", value: randomUUID() + randomUUID() },
                SH_PUBLIC_APPROVED_REPOSITORIES: { type: "text", value: slug },
                SH_REPOSITORY_PROVISIONERS: { type: "text", value: "test-driver" },
                AUTH_DEV_MODE: { type: "text", value: "true" },
              },
              exports: {
                ShHubObject: { type: "durable-object", storage: "sqlite" },
                ShBoxObject: {
                  type: "durable-object",
                  storage: "sqlite",
                  container: { images: [{ name: "ShSandboxContainer", image }] },
                },
              },
            },
          },
        ],
      })
      const hosted = (await mf.ready).href
      vite = await createServer({
        configFile: false,
        root,
        cacheDir: join(built, "vite-cache"),
        logLevel: "error",
        server: {
          port: 0,
          hmr: false,
          proxy: {
            "/api": { target: hosted, ws: true },
            "/auth": { target: hosted },
          },
        },
      })
      await vite.listen()
      const origin = vite.resolvedUrls!.local[0]!
      const cliUpgrades: boolean[] = []
      vite.httpServer!.on("upgrade", (request) => {
        if (request.headers.authorization?.startsWith("Bearer ")) {
          cliUpgrades.push(!new URL(request.url!, origin).searchParams.has("token"))
        }
      })
      const page = await browser.newPage()
      const boxes = await mf.getDurableObjectNamespace("ShBoxObject", worker)
      const stopAndCheckSnapshot = async (sandboxId: string, path: string, expectedHash: string) => {
        const stop = await page.request.post(new URL(`/api/sandboxes/${sandboxId}/stop`, origin).href)
        expect(stop.status()).toBe(200)
        const { sandbox: stopped } = await stop.json()
        expect(stopped.status).toBe("stopped")
        const receipt = await boxes.get(boxes.idFromName(sandboxId)).fetch("http://sandbox/internal/stop", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ sandboxId: sandboxId, operationId: stopped.stopOperationId }),
        })
        expect(receipt.status).toBe(200)
        const proof = await receipt.json() as { checkpointId: string }
        expect(proof).toMatchObject({
          sandboxId: sandboxId,
          operationId: stopped.stopOperationId,
          checkpointKind: "snapshot",
          checkpointId: expect.stringMatching(/^[0-9a-f-]{36}$/i),
          computeStopped: true,
        })
        const snapshotImage = `workerd-container-snap-${proof.checkpointId}`
        snapshotImages.add(snapshotImage)
        expect(docker([
          "run", "--rm", "--network", "none", "--read-only", "--cap-drop", "ALL",
          "--security-opt", "no-new-privileges", "--entrypoint", "/usr/bin/sha256sum",
          snapshotImage, path,
        ])).toBe(`${expectedHash}  ${path}`)
      }
      const login = await page.request.get(
        new URL("/auth/github?login=test-driver&role=maintainer", origin).href,
        {
          maxRedirects: 0,
        },
      )
      expect(login.status()).toBe(302)
      const launches: string[] = []
      page.on("request", (request) => {
        const path = new URL(request.url()).pathname
        if (request.method() === "POST" && path.startsWith(`/api/repos/${slug}/add`)) launches.push(path)
      })
      await page.goto(new URL(`/${slug}`, origin).href)
      const add = page.getByRole("button", { name: "Add repo", exact: true })
      await see(add).toBeVisible()
      await page.reload()
      await see(add).toBeVisible()
      const inventory = await page.request.get(new URL("/api/sandboxes", origin).href)
      expect(inventory.status()).toBe(200)
      expect((await inventory.json()).sandboxes).toEqual([])
      const beforeAdd = await page.request.get(new URL("/api/hub/v1/repos", origin).href)
      expect(beforeAdd.status()).toBe(200)
      expect((await beforeAdd.json()).repos).toEqual([])
      expect(launches).toEqual([])
      let readmeHash: string | undefined
      if (liveImport) {
        const completed = page.waitForResponse(
          (response) =>
            response.request().method() === "POST" &&
            new URL(response.url()).pathname === `/api/repos/${slug}/add/launch`,
          { timeout: 90_000 },
        )
        await add.click()
        const launched = await completed
        expect(launched.status()).toBe(200)
        const result = await launched.json()
        expect(result).toMatchObject({
          state: "ready",
          sourceCommitOid: expect.stringMatching(/^[0-9a-f]{40}$/),
        })
        const { sourceCommitOid } = result
        const source = await fetch(`https://raw.githubusercontent.com/${slug}/${sourceCommitOid}/README.md`)
        expect(source.status).toBe(200)
        readmeHash = createHash("sha256")
          .update(new Uint8Array(await source.arrayBuffer()))
          .digest("hex")
        const storage = `/api/hub/v1/repos/${slug}`
        const repository = await page.request.get(new URL("/api/hub/v1/repos", origin).href)
        const { repos } = await repository.json()
        const installed = repos.find((repo: { id: string }) => repo.id === slug)
        expect(installed).toBeDefined()
        const ref = await page.request.get(new URL(`${storage}/refs/${installed.defaultBranch}`, origin).href)
        expect(ref.status()).toBe(200)
        const { commitId } = await ref.json()
        const tree = await page.request.get(new URL(`${storage}/commits/${commitId}/tree.json`, origin).href)
        expect(tree.status()).toBe(200)
        const { entries } = await tree.json()
        expect(entries).toContainEqual(expect.objectContaining({ path: "README.md", sha256: readmeHash }))
        const blob = await page.request.get(new URL(`/api/hub/v1/blobs/${readmeHash}`, origin).href)
        expect(blob.status()).toBe(200)
        expect(
          createHash("sha256")
            .update(await blob.body())
            .digest("hex"),
        ).toBe(readmeHash)
      } else {
        // The offline transport test uses the real Hub provisioning endpoint.
        const provision = await page.request.post(new URL("/api/hub/v1/repos", origin).href, {
          data: { org: "e2e", name: "terminal", visibility: "public" },
        })
        expect(provision.status()).toBe(201)
        await page.reload()
      }
      const driving = page.locator(".sh-pill.driving")
      await see(driving).toBeVisible({ timeout: 45_000 })
      const terminal = page.locator(".sh-terminal-host pre")
      const command = async (line: string) => {
        await terminal.click()
        await page.keyboard.type(line)
        await page.keyboard.press("Enter")
      }
      await command('printf "mount=%s\\n" "$PWD"')
      await see(terminal).toContainText(`mount=/s/${slug}`)
      if (readmeHash) {
        await command("sha256sum README.md")
        await see(terminal).toContainText(`${readmeHash}  README.md`)
      }
      await command(
        "if (printf test > main-overlay-proof) 2>/dev/null; then echo unexpected-write; else printf 'main-%s\\n' protected; fi",
      )
      await see(terminal).toContainText("main-protected")
      // API-only forks have no guest or draft filesystem. Stop must release
      // quota without attaching/waking a container, including repeated usage.
      for (let index = 0; index < 2; index++) {
        const created = await page.request.post(new URL(`/api/sandboxes/main-${slug.replace("/", "-")}/fork`, origin).href, { data: {} })
        expect(created.status()).toBe(201)
        const untouched = await created.json()
        const stop = await page.request.post(new URL(`/api/sandboxes/${untouched.sandbox.id}/stop`, origin).href)
        expect(stop.status()).toBe(200)
        const finished = await stop.json()
        expect(finished.sandbox.status).toBe("stopped")
        const proof = await boxes.get(boxes.idFromName(untouched.sandbox.id)).fetch("http://sandbox/internal/stop", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ sandboxId: untouched.sandbox.id, operationId: finished.sandbox.stopOperationId }),
        })
        expect(proof.status).toBe(200)
        expect(await proof.json()).toMatchObject({ sandboxId: untouched.sandbox.id, checkpointKind: "pristine", computeStopped: true })
        expect(finished.quota.activeSandboxes).toBe(untouched.quota.activeSandboxes - 1)
        const repeated = await page.request.post(new URL(`/api/sandboxes/${untouched.sandbox.id}/stop`, origin).href)
        expect(repeated.status()).toBe(200)
        expect((await repeated.json()).sandbox.stopOperationId).toBe(finished.sandbox.stopOperationId)
      }
      const forked = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/fork"),
      )
      await page.getByRole("button", { name: "Fork", exact: true }).click()
      const fork = await (await forked).json()
      await see(page).toHaveURL(new URL(`/${slug}/${fork.sandbox.id}`, origin).href)
      await see(driving).toBeVisible({ timeout: 75_000 })
      const draft = "worker-terminal-checkout"
      await command(
        `printf %s ${draft} > browser-proof.txt && sfs flush --ctl http://127.0.0.1:7781 >/dev/null && printf 'draft-%s\\n' durable`,
      )
      await see(terminal).toContainText("draft-durable", { timeout: 30_000 })
      const draftHash = createHash("sha256").update(draft).digest("hex")
      const sandboxRecord = await page.request.get(
        new URL(`/api/hub/v1/sandboxes/${fork.sandbox.id}`, origin).href,
      )
      expect(sandboxRecord.status()).toBe(200)
      expect((await sandboxRecord.json()).overlay).toContainEqual(
        expect.objectContaining({
          repoId: slug,
          path: "browser-proof.txt",
          sha256: draftHash,
        }),
      )
      const saved = await page.request.get(new URL(`/api/hub/v1/blobs/${draftHash}`, origin).href)
      expect(saved.status()).toBe(200)
      expect(await saved.text()).toBe(draft)
      const lastDraft = randomUUID()
      const lastHash = createHash("sha256").update(lastDraft).digest("hex")
      await command(`printf %s ${lastDraft} > before-stop.txt && printf %s ${lastDraft} > /workspace/fork-proof && sha256sum before-stop.txt`)
      await see(terminal).toContainText(lastHash)
      const forkRecord = new URL(`/api/hub/v1/sandboxes/${fork.sandbox.id}`, origin).href
      const beforeStop = await (await page.request.get(forkRecord)).json()
      expect(beforeStop.overlay).not.toContainEqual(expect.objectContaining({ path: "before-stop.txt" }))
      await stopAndCheckSnapshot(fork.sandbox.id, "/workspace/fork-proof", lastHash)
      const afterStop = await (await page.request.get(forkRecord)).json()
      expect(afterStop.generation).toBeGreaterThan(beforeStop.generation)
      expect(afterStop.overlay).toContainEqual(expect.objectContaining({ repoId: slug, path: "before-stop.txt", sha256: lastHash }))
      const restoredDraft = await page.request.get(new URL(`/api/hub/v1/blobs/${lastHash}`, origin).href)
      expect(restoredDraft.status()).toBe(200)
      expect(await restoredDraft.text()).toBe(lastDraft)
      await page.goto(new URL(`/${slug}`, origin).href)
      await see(driving).toBeVisible({ timeout: 75_000 })

      await command(
        'cd /tmp && export proof=persist; test -t 0 && printf "retained=%s:%s:P%s\\n" "$proof" "$PWD" "$$"',
      )
      await see(terminal).toContainText(/retained=persist:\/tmp:P\d+/)
      const pid = /retained=persist:\/tmp:P(\d+)/.exec(await terminal.innerText())![1]
      await command('printf "live-%s\\n" stream; sleep 20')
      await see(terminal).toContainText("live-stream", { timeout: 5_000 })
      await page.keyboard.press("Control+c")
      await command('printf "interrupt-%s\\n" ok')
      await see(terminal).toContainText("interrupt-ok", { timeout: 5_000 })
      await page.reload()
      await see(driving).toBeVisible()
      await see(terminal).toContainText(`retained=persist:/tmp:P${pid}`)
      await command('printf "after=%s:%s:P%s\\n" "$proof" "$PWD" "$$"')
      await see(terminal).toContainText(`after=persist:/tmp:P${pid}`)
      const viewer = await browser.newPage()
      await viewer.goto(
        new URL(`/auth/github?login=guest&role=user&returnTo=${encodeURIComponent(`/${slug}`)}`, origin).href,
      )
      const viewerTerminal = viewer.locator(".sh-terminal-host pre")
      await see(viewerTerminal).toContainText(`after=persist:/tmp:P${pid}`)
      await see(viewer.getByRole("button", { name: "Drive", exact: true })).toHaveCount(0)
      const viewerSession = (await viewer.context().cookies()).find((cookie) => cookie.name === "smithers_sh_session")
      if (!viewerSession) throw new Error("Local viewer session missing")
      const cli = spawn(process.execPath, [
        "--import=vibelang/register", "src/cli/main.ts", "attach", "--repo", slug, "--url", origin.replace(/\/$/, ""),
      ], {
        cwd: root,
        env: { ...process.env, SMITHERS_TOKEN: viewerSession.value },
        stdio: ["ignore", "pipe", "ignore"],
      })
      let cliScreen = ""
      cli.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        cliScreen = (cliScreen + chunk).slice(-65_536)
      })
      try {
        await see.poll(() => cliScreen.includes(`after=persist:/tmp:P${pid}`), { timeout: 15_000 }).toBe(true)
        await command('printf "cli-%s\\n" attached')
        await see.poll(() => cliScreen.includes("cli-attached")).toBe(true)
        expect(cliUpgrades).toEqual([true])
      } finally {
        cli.kill()
      }
      await viewerTerminal.pressSequentially("touch /tmp/read-only-viewer-wrote")
      await viewerTerminal.press("Enter")
      await command('test ! -e /tmp/read-only-viewer-wrote && printf "viewer-%s\\n" restricted')
      await see(viewerTerminal).toContainText("viewer-restricted")
      await viewer.close()
      const observer = await browser.newPage({ viewport: { width: 820, height: 640 } })
      await observer.goto(
        new URL(
          `/auth/github?login=second&role=maintainer&returnTo=${encodeURIComponent(`/${slug}`)}`,
          origin,
        ).href,
      )
      const observerTerminal = observer.locator(".sh-terminal-host pre")
      await see(observer.locator(".sh-pill.viewing")).toBeVisible()
      await see(observerTerminal).toContainText(`after=persist:/tmp:P${pid}`)
      await observerTerminal.pressSequentially("touch /tmp/observer-wrote")
      await observerTerminal.press("Enter")
      await command('test ! -e /tmp/observer-wrote && printf "observer-%s\\n" blocked')
      await see(observerTerminal).toContainText("observer-blocked")
      await observer.getByRole("button", { name: "Drive", exact: true }).click()
      await see(observer.locator(".sh-pill.driving")).toBeVisible()
      await see(page.locator(".sh-pill.viewing")).toBeVisible()
      await command("touch /tmp/retired-driver-wrote")
      await observerTerminal.pressSequentially(
        'test ! -e /tmp/retired-driver-wrote && printf "handoff=%s:P%s\\n" "$proof" "$$"',
      )
      await observerTerminal.press("Enter")
      await see(terminal).toContainText(`handoff=persist:P${pid}`)
      await observerTerminal.pressSequentially("exit")
      await observerTerminal.press("Enter")
      const exitNotice = "Shell exited. Press Enter to start a new shell."
      await see(observerTerminal).toContainText(exitNotice)
      await page.reload()
      await see(terminal).toContainText(exitNotice)
      await see(page.locator(".sh-pill.viewing")).toBeVisible()
      await terminal.press("Enter")
      await see(observerTerminal).toContainText(exitNotice)
      await observerTerminal.press("Enter")
      await observerTerminal.pressSequentially('printf "new-shell=P%s\\n" "$$"')
      await observerTerminal.press("Enter")
      await see(terminal).toContainText(/new-shell=P\d+/)
      expect(/new-shell=P(\d+)/.exec(await terminal.innerText())![1]).not.toBe(pid)
      await observer.close()

      // Write through the live terminal, then recover those bytes independently
      // from the provider checkpoint created by the sidebar's Stop operation.
      const scratch = await page.request.post(new URL("/api/sandboxes/open", origin).href, {
        data: { kind: "empty" },
      })
      expect(scratch.status()).toBe(201)
      const { sandbox: empty } = await scratch.json()
      await page.goto(new URL(`/app/${empty.id}`, origin).href)
      await see(driving).toBeVisible({ timeout: 75_000 })
      const scratchMarker = randomUUID()
      const scratchHash = createHash("sha256").update(scratchMarker).digest("hex")
      await command(`printf %s ${scratchMarker} > /workspace/scratch-proof && sha256sum /workspace/scratch-proof`)
      await see(terminal).toContainText(scratchHash)
      await stopAndCheckSnapshot(empty.id, "/workspace/scratch-proof", scratchHash)
      await see(driving).toHaveCount(0)
      const stoppedSession = await mf.dispatchFetch(`http://fixture/api/sandboxes/${empty.id}/ws`, {
        headers: {
          upgrade: "websocket",
          cookie: (await page.context().cookies()).map((c) => `${c.name}=${c.value}`).join("; "),
        },
      })
      expect(stoppedSession.status).toBe(409)
      const ownerSession = (await page.context().cookies()).find((cookie) => cookie.name === "smithers_sh_session")
      if (!ownerSession) throw new Error("Local owner session missing")
      const stoppedCli = spawn(process.execPath, [
        "--import=vibelang/register", "src/cli/main.ts", "attach", "--sandbox", empty.id, "--url", origin,
      ], {
        cwd: root, env: { ...process.env, SMITHERS_TOKEN: ownerSession.value },
        stdio: "ignore", signal: AbortSignal.timeout(15_000),
      })
      expect((await once(stoppedCli, "exit"))[0]).toBe(1)
    } finally {
      await browser.close()
      await vite?.close()
      await mf?.dispose()
      await rm(built, { recursive: true, force: true })
      // Miniflare leaves its per-object containers running after dispose.
      const owned = docker(["ps", "-a", "--format", "{{.Names}}"])
        .split("\n")
        .filter((n) => n.startsWith(`workerd-${worker}-`))
      if (owned.length) docker(["rm", "-f", ...owned])
      for (const image of snapshotImages) docker(["image", "rm", image])
    }
  },
  180_000,
)

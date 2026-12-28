#!/usr/bin/env node
/**
 * Gated deployment script for smithers.sh (`pnpm --filter @smthrs/sh deploy`):
 *   1. Pre-deploy gate: typecheck -> unit/integration tests -> Vite build -> real local Chromium E2E
 *   2. Cloudflare Alchemy deploy (`alchemy deploy --stage prod --yes`)
 *   3. Post-deploy gate: real Chromium E2E against the live deployed URL
 */
import { spawnSync } from "node:child_process"
import { resolve } from "node:path"

const appDir = resolve(import.meta.dirname, "..")

const step = (label, cmd, args, extraEnv = {}) => {
  console.log(`\n==> ${label}`)
  const res = spawnSync(cmd, args, {
    cwd: appDir,
    stdio: "inherit",
    env: { ...process.env, ...extraEnv },
  })
  if (res.status !== 0) {
    console.error(`\n[FAILED] ${label} (exit ${res.status ?? 1})`)
    process.exit(res.status ?? 1)
  }
}

const appDomain = process.env.APP_DOMAIN ?? "smithers.sh"
const liveUrl =
  process.env.DEPLOY_VERIFY_URL ??
  (appDomain && appDomain !== "workers.dev" ? `https://${appDomain}` : undefined)

// 1. Pre-deploy gate (local)
step("Pre-deploy: typecheck", "pnpm", ["run", "typecheck"])
step("Pre-deploy: unit & integration tests", "pnpm", ["run", "test"])
step("Pre-deploy: local Playwright E2E (built SPA + real shell + multiplayer)", "pnpm", [
  "run",
  "e2e",
])

step("Pre-deploy: repository hosting requests with local Postgres", "pnpm", ["run", "e2e:waitlist"])

step("Pre-deploy: repository MCP consent and token exchange", "pnpm", ["run", "e2e:mcp"])

// 2. Alchemy deploy
step("Deploy: Alchemy Cloudflare production deploy", "pnpm", ["run", "alchemy:deploy"], {
  APP_DOMAIN: appDomain,
  ...(process.env.APP_DOMAIN_REDIRECTS !== undefined
    ? { APP_DOMAIN_REDIRECTS: process.env.APP_DOMAIN_REDIRECTS }
    : appDomain === "smithers.sh"
      ? { APP_DOMAIN_REDIRECTS: "www.smithers.sh" }
      : {}),
})

// 3. Post-deploy gate (live production)
if (liveUrl) {
  // Give Cloudflare ~12s of idle time so warm Durable Objects roll over to the newly uploaded script before E2E hits them.
  const settleSeconds = Number(process.env.DEPLOY_SETTLE_SECONDS ?? 12)
  if (settleSeconds > 0) {
    console.log(`\n==> Waiting ${settleSeconds}s for Cloudflare Durable Objects to roll over...`)
    await new Promise((r) => setTimeout(r, settleSeconds * 1000))
  }
  step(`Post-deploy: live Playwright E2E against ${liveUrl}`, "pnpm", ["run", "e2e"], {
    BASE_URL: liveUrl,
  })
} else {
  console.log("\nSkipping post-deploy E2E (set APP_DOMAIN or DEPLOY_VERIFY_URL to verify live).")
}

import { randomUUID } from "node:crypto"
import { expect, type APIRequestContext } from "@playwright/test"
import { canonicalSlug } from "../src/protocol/Repository.ts"

/** The live release test and the local workerd container exercise the same FUSE write. */
export async function verifyMountedFork(request: APIRequestContext, execUrl: string, repo: string) {
  const [org, name] = repo.split("/")
  expect(canonicalSlug(org, name)).toBe(repo)
  const filename = `.smithers-e2e-${randomUUID()}`
  const exec = await request.post(execUrl, { data: {
    command: [
      "set -euC",
      "findmnt --noheadings --mountpoint /s --output FSTYPE | grep -Eq '^fuse([.]|$)'",
      `cd '/s/${repo}'`,
      `echo citc-fuse-ok > '${filename}'`,
      `cat '${filename}'`,
      `rm '${filename}'`,
      "curl -fsS http://169.254.1.1:80/v1/health",
    ].join(" && "),
  } })
  expect(exec.status()).toBe(200)
  const { exitCode, output } = await exec.json()
  expect(exitCode).toBe(0)
  const [marker, health] = output.trim().split(/\r?\n/)
  expect(marker).toBe("citc-fuse-ok")
  expect(JSON.parse(health)).toMatchObject({ ok: true, storage: "r2+do-sqlite" })
}

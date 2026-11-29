import * as Cloudflare from "@alchemy.run/cloudflare"
import { deferred } from "vibelang-unplugin/deferred"

/**
 * Cloudflare R2 content-addressed object store for Layer 1 CitC Hub (`@smithers/hub`).
 * Stores immutable SHA-256 blobs, SFS1 manifests, and Smithers package store archives.
 */
export const ShBlobs = Cloudflare.R2.Bucket("ShBlobs", {})

/**
 * Rolldown build options so Alchemy compiles transitive `.vibe` SDK modules
 * (e.g. `@smthrs/flow`'s `StepTrace.vibe` via `@smthrs/platform-cloudflare`).
 */
export const shWorkerBuild = {
  input: {
    plugins: [
      Object.assign(deferred("rolldown"), {
        "~alchemy/DeferredPlugin": "vibelang-unplugin/rolldown",
      }),
    ],
  },
}

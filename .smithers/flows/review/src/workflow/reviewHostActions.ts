/**
 * The review flow's implementations that need a checkout and a filesystem.
 *
 * `PrepareReview` reads the change set from git or jj through the host's
 * process and filesystem services, and `RenderWalkthrough` writes the HTML
 * walkthrough to disk. Everything else the rounds run is pure and lives in
 * `reviewActions.ts`, so a host without a checkout can register the rounds
 * with its own implementations of these two.
 *
 * @since 1.0.0
 */
import { FileSystem, Layer } from "effect"
import * as Effect from "effect/Effect"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"
import { withIo } from "../io.ts"
import { loadReviewSnapshot } from "../review/loadReviewSnapshot.ts"
import { preparedReviewOf } from "../review/preparedReviewOf.ts"
import { pluralize } from "../text/pluralize.ts"
import { fitResult, tooLargeToRead } from "../walkthrough/fitResult.ts"
import { normalizeStory } from "../walkthrough/normalizeStory.ts"
import { nothingToReview } from "../walkthrough/nothingToReview.ts"
import { previousWalkthrough } from "../walkthrough/previousWalkthrough.ts"
import { renderWalkthroughHtml } from "../walkthrough/renderWalkthroughHtml.ts"
import { manifestElement } from "../walkthrough/reviewManifest.ts"
import { sinceSummary } from "../walkthrough/sinceSummary.ts"
import { trackEdits } from "../walkthrough/trackEdits.ts"
import { walkthroughPath } from "../walkthrough/walkthroughPath.ts"
import { writeWalkthroughArtifact } from "../walkthrough/writeWalkthroughArtifact.ts"
import { PrepareReview, RenderWalkthrough, withNarratorWarning } from "./reviewActions.ts"
import { ChangeSetUnreadable, reasonOf, WalkthroughUnwritable } from "./reviewFailureSchema.ts"

/**
 * The implementation layer for {@link PrepareReview}.
 *
 * @since 1.0.0
 * @category layers
 */
export const prepareReviewLayer = Layer.unwrap(Effect.gen(function*() {
  const fs = yield* FileSystem.FileSystem
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  return PrepareReview.toLayer(({ input }) =>
    Effect.gen(function*() {
      // Without review seats the per-file steps never run, so the finalizer must
      // see `runReview: false` and report "skipped" rather than "failed".
      //
      // The previous walkthrough is read here and carried in the payload. The
      // render step overwrites it, so a resumed render would compare with itself.
      const { snapshot, previous } = yield* Effect.tryPromise({
        try: (signal) =>
          withIo({ fs, spawner, signal }, async () => {
            const snapshot = await loadReviewSnapshot(input, { out: input.out, db: "" })
            const outPath = walkthroughPath(snapshot.target.repoDir, input.out)
            return { snapshot, previous: await previousWalkthrough(snapshot.target, outPath) }
          }),
        catch: (cause) => new ChangeSetUnreadable({ repo: input.repo, message: reasonOf(cause) })
      })
      const prepared = preparedReviewOf(snapshot)
      const result = { ...prepared, changes: trackEdits(prepared.changes, snapshot.diffs, previous) }
      const tooLarge = tooLargeToRead(result)
      if (tooLarge !== "") return yield* new ChangeSetUnreadable({ repo: input.repo, message: tooLarge })
      return result
    })
  )
}))

/**
 * The implementation layer for {@link RenderWalkthrough}.
 *
 * @since 1.0.0
 * @category layers
 */
export const renderWalkthroughLayer = Layer.unwrap(Effect.gen(function*() {
  const fs = yield* FileSystem.FileSystem
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  return RenderWalkthrough.toLayer(
    ({ changes, input, review: originalReview, story: rawStory, target, narrateFailure }) =>
      Effect.gen(function*() {
        const review = withNarratorWarning(originalReview, narrateFailure)
        const story = normalizeStory(rawStory, changes.files)
        const generatedAt = new Date().toISOString()
        const outPath = walkthroughPath(target.repoDir, input.out)
        const page = {
          title: input.title,
          story,
          files: changes.files,
          comments: review.comments,
          outcome: {
            status: review.status,
            warnings: review.warnings,
            files: changes.files.map((file) => {
              const gaps = review.warnings.filter((warning) =>
                warning.file === file.path &&
                (warning.type === "subtask_error" || warning.type === "diff_truncated")
              )
              const reason = !file.reviewed ?
                file.excludeReason || "outside review scope"
                : review.status === "skipped" ?
                "review skipped"
                : gaps.length > 0 ?
                gaps.map((warning) => warning.message || "file review failed or incomplete").join("; ")
                : review.status === "failed" ?
                "review failed"
                : ""
              return { path: file.path, status: reason ? "not_reviewed" as const : "reviewed" as const, reason }
            })
          },
          repoDir: target.repoDir,
          mode: target.mode,
          ref: target.ref,
          revision: target.revision,
          previous: changes.previous,
          // Without its explanation this page is not a reading, so the next run starts afresh instead of folding it.
          manifest: narrateFailure === "" ? manifestElement(target, changes, generatedAt) : "",
          generatedAt,
          diffStyle: input.split ? "split" as const : "unified" as const
        }
        const html = yield* Effect.promise(() => renderWalkthroughHtml(page))
        const artifactPath = yield* Effect.tryPromise({
          try: (signal) =>
            withIo({ fs, spawner, signal }, () => writeWalkthroughArtifact(target.repoDir, outPath, html)),
          catch: (cause) => new WalkthroughUnwritable({ path: outPath, message: reasonOf(cause) })
        })
        const result = {
          review,
          walkthrough: {
            path: outPath,
            artifactPath,
            bytes: Buffer.byteLength(html),
            chapters: story.chapters.length,
            files: changes.files.length,
            findings: review.comments.length,
            message: [
              `Walkthrough written to ${outPath} (${pluralize(story.chapters.length, "chapter")}, ${
                pluralize(review.comments.length, "finding")
              }).`,
              changes.previous === undefined ? "" : `Since the last one: ${sinceSummary(changes)}.`,
              changes.files.length === 0 ? nothingToReview(target.mode) : ""
            ].filter(Boolean).join(" ")
          },
          story
        }
        const title = input.title || story.headline
        const shown = yield* Effect.promise(() =>
          fitResult(html, () => renderWalkthroughHtml({ ...page, fullPage: outPath }), { ...result, title }, outPath)
        )
        return { ...result, ui: { kind: "html" as const, title, html: shown } }
      })
  )
}))

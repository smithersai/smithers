import type { Changes } from "./changesSchema.ts"
import { escapeHtml } from "./escapeHtml.ts"

/**
 * The largest result, encoded as JSON, a run can record. The journal refuses
 * an event above 2,031,616 bytes and fails the run; the difference is room for
 * the fields the flow adds around this step's result.
 */
export const MAX_RESULT_BYTES = 1_900_000

const encodedBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value))

/**
 * Why a change cannot be read in one run, or `""` when it can. It names the
 * files to leave out, because one generated file is usually most of the text.
 *
 * @since 1.0.0
 * @category constructors
 */
export function tooLargeToRead(result: { readonly changes: Changes }): string {
  const bytes = encodedBytes(result)
  if (bytes <= MAX_RESULT_BYTES) return ""
  const megabytes = (count: number) => (count / 1_000_000).toFixed(1)
  const largest = [...result.changes.files].sort((a, b) => Buffer.byteLength(b.diff) - Buffer.byteLength(a.diff)).slice(
    0,
    3
  )
  return `The change is too large to review at once: ${megabytes(bytes)} MB, and one run holds ${
    megabytes(MAX_RESULT_BYTES)
  } MB. Its largest files are ${
    largest.map((file) => file.path).join(", ")
  }. Add a generated file to .gitignore if it is untracked, or review one commit at a time.`
}

/**
 * The page a run's result carries: the full one when it fits beside `rest`,
 * else the one `lighter` renders, else a note naming the file.
 *
 * The full page is on disk at `path` either way. Without this, a run over a
 * large change would write its page and then lose every finding with its result.
 *
 * @since 1.0.0
 * @category constructors
 */
export async function fitResult(
  full: string,
  lighter: () => Promise<string>,
  rest: unknown,
  path: string
): Promise<string> {
  const left = MAX_RESULT_BYTES - encodedBytes(rest)
  if (encodedBytes(full) <= left) return full
  const light = await lighter()
  return encodedBytes(light) <= left
    ? light
    : `<!doctype html><html lang="en"><meta charset="utf-8"><title>Walkthrough</title><p>This walkthrough is too large to show here. Open <code>${
      escapeHtml(path)
    }</code>.</p></html>`
}

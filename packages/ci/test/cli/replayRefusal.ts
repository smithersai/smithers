import type { Outcome } from "./repo.ts"

const preparing = /^smithers-ci: ([1-9]\d*)s elapsed · preparing replay · time remaining unknown · next update in 10s$/

/** Only the replay timer can speak before the refusal. Keep every other byte for the exact comparison. */
export const replayRefusal = (result: Outcome): Outcome => {
  let offset = 0
  let previous = 0
  for (const line of result.stderr.split("\n")) {
    const tick = preparing.exec(line)
    if (tick === null) break
    const elapsed = Number(tick[1])
    if (!Number.isSafeInteger(elapsed) || elapsed <= previous) break
    previous = elapsed
    offset += line.length + 1
  }
  return result.stderr.startsWith("smithers-ci: replay: ", offset)
    ? { ...result, stderr: result.stderr.slice(offset) }
    : result
}

// Cap a single file's diff before embedding it in an agent prompt, so one huge
// file cannot crowd out the rest of the review context. Every prompt truncates
// through here, so they share one marker.
export function trimDiff(diff: string, limit: number): string {
  if (diff.length <= limit) return diff
  return `${diff.slice(0, limit)}\n[diff truncated for prompt size]`
}

/** Checks an issue in the July 2026 format for the ways it could overstate what was read. */
const COMMUNITY = /^(hn|lobsters|reddit|bsky)\b/

export const auditIssue = (issue) => {
  const found = []
  const add = (rule, where, detail) => found.push({ rule, where, detail })
  const day = Date.parse(issue.window.start)
  for (const story of issue.stories) {
    for (const source of story.sources) {
      if (COMMUNITY.test(source.id) && source.primary) add("link-called-primary", story.id, source.url)
      const [, y, m, d] = /\/(20\d\d)[/-](\d\d)[/-](\d\d)(?:[/-]|$)/.exec(source.url) ?? []
      if (y !== undefined && day - Date.parse(`${y}-${m}-${d}T23:59:59Z`) > 86_400_000) add("old-page-as-new", story.id, source.url)
    }
    if (story.whyItMatters === story.dek) add("same-sentence-twice", story.id, story.dek)
    if (/\bSRC-\d+/.test(`${story.whatHappened} ${story.dek}`)) add("internal-id-in-copy", story.id, story.headline)
  }
  for (const [index, item] of issue.brief.entries()) {
    if (/\.\.\.$/.test(item.headline)) add("headline-cut-off", `brief ${index + 1}`, item.headline)
    if (/\bSRC-\d+/.test(item.text)) add("internal-id-in-copy", `brief ${index + 1}`, item.text)
    if (item.storyId === undefined) add("brief-without-source", `brief ${index + 1}`, item.headline)
  }
  for (const source of issue.coverage.sourcesChecked) if (!source.ok) add("source-not-read", source.id, source.error ?? "failed")
  return found
}

import { createHash } from "node:crypto"
import type { Analysis, ContentInput, Draft, Evidence, Review } from "./schema.ts"

export const digest = (value: string | Uint8Array): string => createHash("sha256").update(value).digest("hex")

/** Replace only this release's narrative; preserve its mechanical commit block. */
export const changelogNarrative = (text: string, version: string, date: string, narrative: string): string => {
  const lines = text.split("\n")
  const start = lines.findIndex((line) => line.startsWith(`## ${version} (`))
  const releaseHeading = /^## \d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)? \(/
  const first = lines.findIndex((line) => releaseHeading.test(line))
  const heading = `## ${version} (${date})`
  if (start < 0) {
    const at = first < 0 ? lines.length : first
    return [...lines.slice(0, at), heading, "", narrative.trim(), "", ...lines.slice(at)].join("\n")
  }
  let end = lines.findIndex((line, index) => index > start && releaseHeading.test(line))
  if (end < 0) end = lines.length
  const marker = lines.findIndex((line, index) =>
    index > start && index < end && line === `<!-- commits:${version} -->`
  )
  return [...lines.slice(0, start + 1), "", narrative.trim(), "", ...lines.slice(marker < 0 ? end : marker)].join("\n")
}

/** Validate the ledger, enabled channels and limits independently of the model. */
export const checkContent = (
  input: ContentInput,
  evidence: Evidence,
  analysis: Analysis,
  draft: Draft,
  review: Review
): Review => {
  const failures: Array<string> = []
  const sources = new Set(evidence.sources)
  const claims = new Map<string, Analysis["claims"][number]>()
  for (const claim of analysis.claims) {
    if (!claim.id || claims.has(claim.id)) failures.push(`Duplicate or empty claim ID: ${claim.id}`)
    claims.set(claim.id, claim)
    if (!claim.text.trim() || !claim.sources.length || claim.sources.some((source) => !sources.has(source))) {
      failures.push(`Claim ${claim.id} has no verifiable evidence source`)
    }
  }
  const checkCopy = (name: string, enabled: boolean, copy: Draft["changelog"]) => {
    if (!enabled) {
      if (copy.text || copy.claimIds.length) failures.push(`${name} is disabled but contains content`)
      return
    }
    if (!copy.text.trim()) failures.push(`${name} is empty`)
    if (!copy.claimIds.length) failures.push(`${name} has no claim references`)
    for (const id of copy.claimIds) if (!claims.has(id)) failures.push(`${name} cites unknown claim ${id}`)
    for (const phrase of ["game-changing", "revolutionary", "seamless", "unlock the future", "10x", "guaranteed"]) {
      if (copy.text.toLowerCase().includes(phrase)) {
        failures.push(`${name} contains unsupported promotional language: ${phrase}`)
      }
    }
  }
  checkCopy("changelog", input.channels.changelog, draft.changelog)
  checkCopy("blog", input.channels.blog, draft.blog)
  if (input.channels.thread) {
    if (!draft.thread.tweets.length || draft.thread.tweets.length > input.maxTweets) {
      failures.push("Thread length is outside the configured limit")
    }
    draft.thread.tweets.forEach((tweet, index) => {
      checkCopy(`tweet ${index + 1}`, true, tweet)
      // Conservative weighted length: non-ASCII code points cost two, URLs
      // cost at least 23. This can reject a borderline valid tweet, but cannot
      // silently treat an emoji-heavy draft as fitting the configured limit.
      const withoutUrls = tweet.text.replace(/https?:\/\/\S+/g, (url) => "x".repeat(Math.max(23, url.length)))
      const length = [...withoutUrls].reduce((count, point) => count + (point.codePointAt(0)! > 0x7f ? 2 : 1), 0)
      if (length > input.maxTweetChars) failures.push(`Tweet ${index + 1} exceeds ${input.maxTweetChars} characters`)
    })
  } else if (draft.thread.tweets.length) failures.push("Thread is disabled but contains tweets")
  if (!Number.isFinite(review.score) || review.score < 0 || review.score > 1) {
    failures.push("Reviewer score must be between 0 and 1")
  }
  if (!review.passed || review.score < input.minScore) {
    failures.push(`Reviewer score ${review.score} did not pass ${input.minScore}`)
  }
  return { passed: failures.length === 0, score: review.score, feedback: [...failures, ...review.feedback] }
}

const xml = (text: string) =>
  text.replace(/[&<>"']/g, (char) =>
    ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      "\"": "&quot;",
      "'": "&apos;"
    })[char]!)

/** The files a release card embeds, so it looks the same wherever it is opened. */
export const cardAssets = {
  logo: "packages/smithers/ui/design/logos/primary/Smithers-dark.svg",
  font: "packages/ci/scripts/site/fonts/Geist.woff2"
}

/** Breaks `text` into at most `max` lines of about `width` characters. A cut line ends in an ellipsis. */
const wrap = (text: string, width: number, max: number): Array<string> => {
  const lines: Array<string> = []
  for (const word of text.trim().split(/\s+/)) {
    if (!lines.length || lines.at(-1)!.length + 1 + word.length > width) lines.push(word)
    else lines[lines.length - 1] += ` ${word}`
  }
  return lines.length > max ? [...lines.slice(0, max - 1), `${lines[max - 1]}…`] : lines
}

/** Native SVG cards in Smithers Paper's dark palette. No image service. */
export const renderCard = (version: string, analysis: Analysis, assets: { logo: string; font: Uint8Array }): string => {
  const title = wrap(analysis.title, 34, 3)
  const top = 316 + title.length * 88
  let room = Math.floor((790 - top) / 48) + 1
  const highlights = analysis.highlights.slice(0, 4).flatMap((highlight) => {
    const lines = wrap(highlight, 72, 2)
    if (lines.length > room) return []
    room -= lines.length
    return lines.map((line, index) => ({ line, first: index === 0 }))
  })
  // The lettering is outlined. Nesting the file keeps its own viewBox.
  const logo = assets.logo.trim().replace(
    /width="[^"]*" height="[^"]*"/,
    "x=\"96\" y=\"88\" width=\"280\" height=\"72\""
  )
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900" viewBox="0 0 1600 900" font-family="Geist, system-ui, sans-serif">
<style>@font-face{font-family:Geist;src:url(data:font/woff2;base64,${
    Buffer.from(assets.font).toString("base64")
  });font-weight:100 900}</style>
<defs><pattern id="dots" width="24" height="24" patternUnits="userSpaceOnUse"><circle cx="12" cy="12" r="1.6" fill="#34354d"/></pattern></defs>
<rect width="1600" height="900" fill="#141521"/>
<rect width="1600" height="900" fill="url(#dots)"/>
${logo}
<text x="1504" y="136" fill="#bdb3ff" font-size="34" font-weight="500" text-anchor="end">${xml(version)}</text>
${
    title.map((line, index) =>
      `<text x="96" y="${300 + index * 88}" fill="#f5f4ff" font-size="80" font-weight="690" letter-spacing="-3">${
        xml(line)
      }</text>`
    ).join("\n")
  }
${
    highlights.map(({ first, line }, index) => {
      const y = top + index * 48
      const port = first ? `<circle cx="104" cy="${y - 11}" r="6" fill="#ffdc3d"/>` : ""
      return `${port}<text x="132" y="${y}" fill="#b4b6cb" font-size="34">${xml(line)}</text>`
    }).join("\n")
  }
<text x="96" y="844" fill="#bdb3ff" font-size="28" font-weight="500">smithers.sh</text>
</svg>\n`
}

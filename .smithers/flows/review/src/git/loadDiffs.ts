import { join } from "node:path"
import { io, runIo } from "../io.ts"
import { reviewMode } from "../review/reviewMode.ts"
import type { OpenCodeReviewInput } from "../workflow/openCodeReviewInputSchema.ts"
import { effectivePath } from "./effectivePath.ts"
import { parseGitDiff } from "./parseGitDiff.ts"
import { revisionsFor } from "./revisions.ts"
import { runCommand } from "./runCommand.ts"
import { gitDiffFormat, runGit } from "./runGit.ts"

const DIFF_CONTEXT_LINES = 3

/**
 * Reads one untracked path the way Git records it, never following a symlink.
 *
 * A symlink contributes its target text, so a link that points outside the
 * repository can never copy the linked file's bytes into a review diff.
 * Anything that is not a regular file (directory, fifo, socket, device)
 * contributes nothing.
 */
type UntrackedBody =
  | { kind: "symlink"; text: string }
  | { kind: "text"; text: string }
  | { kind: "binary"; executable: boolean }

/** Git's own test: a NUL byte in the first 8000 bytes makes a file binary. */
const BINARY_SNIFF_BYTES = 8000

async function readUntrackedBody(fullPath: string): Promise<UntrackedBody | null> {
  const fs = io().fs
  if (!await runIo(fs.exists(fullPath))) {
    // A dangling symbolic link still contributes its target text.
    try {
      return { kind: "symlink", text: await runIo(fs.readLink(fullPath)) }
    } catch {
      return null
    }
  }
  try {
    return { kind: "symlink", text: await runIo(fs.readLink(fullPath)) }
  } catch {
    // A regular file has no link target; inspect its type and bytes below.
  }
  const stat = await runIo(fs.stat(fullPath))
  if (stat.type !== "File") return null
  const bytes = await runIo(fs.readFile(fullPath))
  if (bytes.subarray(0, BINARY_SNIFF_BYTES).includes(0)) {
    return { kind: "binary", executable: (stat.mode & 0o111) !== 0 }
  }
  return { kind: "text", text: new TextDecoder().decode(bytes) }
}

const QUOTED_ESCAPES: Record<string, string> = {
  "\u0007": "\\a",
  "\b": "\\b",
  "\t": "\\t",
  "\n": "\\n",
  "\u000b": "\\v",
  "\f": "\\f",
  "\r": "\\r",
  "\"": "\\\"",
  "\\": "\\\\"
}

/**
 * Spells a path the way `git diff` does under `core.quotePath=false`: bare,
 * unless it holds a quote, backslash or control character, which Git
 * C-quotes (other control bytes as octal escapes).
 */
function quoteGitPath(path: string) {
  const needsQuote = (char: string) =>
    char === "\"" || char === "\\" || char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127
  if (![...path].some(needsQuote)) return path
  const body = [...path].map((char) =>
    needsQuote(char)
      ? QUOTED_ESCAPES[char] ?? `\\${char.charCodeAt(0).toString(8).padStart(3, "0")}`
      : char
  ).join("")
  return `"${body}"`
}

async function workspaceDiffText(repoDir: string, prefix: string) {
  const revisions = await revisionsFor(repoDir)
  const recorded = await revisions.workingCopy()
  if (recorded !== null) return revisions.commitDiff(recorded)
  let tracked = ""
  const trackedResult = await runCommand(
    "git",
    ["-c", "core.quotepath=false", "diff", "HEAD", ...gitDiffFormat, `-U${DIFF_CONTEXT_LINES}`, "--"],
    repoDir
  )
  if (trackedResult.exitCode === 0 && trackedResult.stdout !== "") {
    tracked = trackedResult.stdout
  } else {
    tracked = await runGit(repoDir, ["diff", "--staged", ...gitDiffFormat, `-U${DIFF_CONTEXT_LINES}`, "--"])
  }

  // NUL-delimited: a name may start or end with spaces or hold a newline.
  // `:/` and `--full-name` list the whole repository by root path, as `git diff` does, from any subdirectory.
  const untracked = await runGit(repoDir, [
    "ls-files",
    "-z",
    "--others",
    "--exclude-standard",
    "--full-name",
    "--",
    ":/"
  ])
  const root = prefix === "" ? repoDir : (await runGit(repoDir, ["rev-parse", "--show-toplevel"])).replace(/\n$/, "")
  const pieces = [tracked]
  for (const relPath of untracked.split("\0").filter((path) => path !== "")) {
    const body = await readUntrackedBody(join(root, relPath))
    if (body === null) continue
    const newName = quoteGitPath(`b/${relPath}`)
    const diffLines = [`diff --git ${quoteGitPath(`a/${relPath}`)} ${newName}`]
    if (body.kind === "binary") {
      // Same record git diff writes for a binary: no bytes ever reach a prompt.
      diffLines.push(
        `new file mode ${body.executable ? "100755" : "100644"}`,
        `Binary files /dev/null and ${newName} differ`
      )
      pieces.push(diffLines.join("\n"))
      continue
    }
    const text = body.text
    const lines = text.endsWith("\n") ? text.slice(0, -1).split("\n") : text.split("\n")
    const lineCount = text.length === 0 ? 0 : lines.length
    const addedLines = text.length > 0 ? lines.map((line) => `+${line}`) : []
    if (body.kind === "symlink") diffLines.push("new file mode 120000")
    diffLines.push(
      "--- /dev/null",
      `+++ ${newName}${newName.includes(" ") && !newName.startsWith("\"") ? "\t" : ""}`,
      `@@ -0,0 +1,${lineCount} @@`,
      ...addedLines
    )
    pieces.push(diffLines.join("\n"))
  }
  return pieces.filter(Boolean).join("\n\n")
}

/** The app's own state dir: never part of the change set it reviews. */
const STATE_DIR = ".smithers-review"

function isOwnPath(path: string, own: ReadonlyArray<string>) {
  return [STATE_DIR, ...own].some((ownPath) => path === ownPath || path.startsWith(`${ownPath}/`))
}

/**
 * Reads the change set and parses it into one record per file. Commit and
 * range mode read recorded revisions through {@link revisionsFor}: jj where
 * `repoDir` holds `.jj`, Git otherwise.
 *
 * `own` names the repo-relative paths this run writes (see `reviewOwnPaths`);
 * they and the `.smithers-review` state dir are left out, so a repository
 * that does not ignore them never has the tool's output reviewed.
 *
 * Nothing else is dropped. A tracked change is part of the change set whatever
 * `.gitignore` says, and in range and commit mode that file belongs to the
 * change under review. Untracked files follow git's own ignore rules.
 * Scope filters (`whyExcluded`) mark files unreviewed; they never hide them.
 *
 * `recorded` names the commit a jj working copy was just recorded as. The diff
 * is read from it, so the change set and the commit a walkthrough cites cannot
 * drift apart when a file is saved in between.
 *
 * @since 1.0.0
 * @category constructors
 */
export async function loadDiffs(
  repoDir: string,
  input: OpenCodeReviewInput,
  own: ReadonlyArray<string> = [],
  recorded: string | null = null
) {
  const mode = reviewMode(input)
  // Git prints root-relative paths even from a subdirectory; `repoDir` and `own` may sit below that root.
  const prefix = await runIo(io().fs.exists(join(repoDir, ".jj")))
    ? ""
    : (await runGit(repoDir, ["rev-parse", "--show-prefix"])).replace(/\n$/, "")
  let diffText = ""
  if (mode === "range") {
    const revisions = await revisionsFor(repoDir)
    diffText = await revisions.rangeDiff(await revisions.forkPoint(input.from.trim(), input.to.trim()), input.to.trim())
  } else if (mode === "commit") {
    diffText = await (await revisionsFor(repoDir)).commitDiff(input.commit.trim())
  } else {
    diffText = recorded === null
      ? await workspaceDiffText(repoDir, prefix)
      : await (await revisionsFor(repoDir)).commitDiff(recorded)
  }

  const ownPaths = prefix === "" ? own : [STATE_DIR, ...own].map((path) => `${prefix}${path}`)
  return parseGitDiff(diffText).filter((diff) => !isOwnPath(effectivePath(diff), ownPaths))
}

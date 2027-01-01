// Structured, versioned content for ci.smithers.sh. The builder, the browser
// tests and the status monitor read these records. Nothing here is parsed out
// of Markdown prose. Raise `contentVersion` when a record changes shape.
// Every example uses synthetic revisions of orchard/press and claims no speedup.
import { previewRelease } from "./preview.ts"

export const contentVersion = 1

/** The command every surface shows, and whether the pinned release can attach. */
export const release = (() => {
  const { version, verb, command } = previewRelease()
  return { version, verb, command, attach: verb === "attach" }
})()

export const page = {
  title: "Keep working while CI verifies",
  description: "Attach Smithers CI to a Git repository with no checked-in configuration. Fast speculative checks on every commit, deterministic verification behind them.",
  eyebrow: "Drop-in CI factory · Zero checked-in config · Self-healing",
  heading: "Keep working while CI verifies.",
  body: [
    "Attach one Smithers factory to any Git repository, with no YAML or ", ["code", "PACKAGE.ts"], " committed. ",
    "Smithers folds your history commit by commit into a private build graph, runs fast checks on every commit (",
    ["code", "unsafe head"], "), verifies deterministically behind them (", ["code", "safe head"],
    "), and settles verified revisions to GitHub when you connect and approve it."
  ],
  caption: "No generated files to commit. Local mode never touches GitHub.",
  prerequisites: "Linux with bubblewrap, Git, Node.js 22.19+ (walkthrough tested on 26.15.1). Run untrusted repositories in an isolated sandbox.",
  unreleased: "attach isn’t in a published release yet. This pinned release inventories your CI, read-only."
}

/** Shapes pair with text so no status depends on color (design §1). */
export const shapes = {
  unsafe: "○", unrun: "□", safe: "●", github: "↗", locked: "🔒", failed: "✕", blocked: "⚠", pass: "✓"
}

/** The illustrative chain beside the hero. */
export const chain = {
  positions: [
    { shape: "github", label: "GitHub main", oid: "a0000000", detail: "Settled · never force-pushed" },
    { shape: "safe", label: "Safe head · verified", oid: "a0000000", detail: "20 of 20 required checks" },
    { shape: "unsafe", label: "Unsafe head · speculative", oid: "d4000004", detail: "Integrated · later work builds here" }
  ],
  revisions: [
    { shape: "safe", oid: "a0000000", state: "Safe head · GitHub" },
    { shape: "unrun", oid: "b1000001", state: "UNRUN" },
    { shape: "unrun", oid: "b2000002", state: "UNRUN" },
    { shape: "unrun", oid: "c3000003", state: "UNRUN" },
    { shape: "unsafe", oid: "d4000004", state: "Checking · 12 of 20" }
  ],
  leapfrog: "Leapfrog: safe head verifies d4000004 directly"
}

/** The four walkthrough scenarios. The first is selected without JavaScript. */
export const scenarios = [
  {
    id: "leapfrog",
    label: "Normal leapfrog",
    summary: "Four pull requests land. Safe head jumps straight to the tip and GitHub moves once.",
    steps: [
      ["unsafe", "Unsafe head · speculative", "#41 to #44 integrate onto unsafe head d4000004. Later work can build on it now."],
      ["unsafe", "Checking", "Safe head stays at a0000000 while every required check runs on d4000004."],
      ["safe", "Safe head · verified", "d4000004 passes: 18 passed fresh · 2 reused. The revisions in between are covered by ancestry, not marked passed."],
      ["github", "GitHub · settled", "GitHub main fast-forwards once, to d4000004."]
    ]
  },
  {
    id: "guard",
    label: "Guard trap and repair",
    summary: "A runtime guard catches a wrong shortcut. Bisection finds the change; Smithers repairs its own main.",
    steps: [
      ["blocked", "Blocked · guard trap", "A synchronous guard traps a computed property access in src/price.ts before any result is accepted."],
      ["failed", "Failed", "Rechecked without the shortcut, web tests fail on d4000004."],
      ["unrun", "Probe pass (originally UNRUN)", "b1000001 passes. Bisection probes revisions that never ran on their own."],
      ["failed", "Probe fail (originally UNRUN)", "b2000002 fails. #42 is the first confirmed failure."],
      ["locked", "HEAD locked · repairing", "Smithers locks its internal HEAD, holds new pushes in order, removes #42 and rebases #43 and #44."],
      ["safe", "Safe head · verified", "The rebuilt tip e4000004 passes. GitHub main was never force-pushed."]
    ],
    note: "When the full checks pass instead, the shortcut was wrong, not the code. Smithers corrects it at the same revision and blames no one."
  },
  {
    id: "queue",
    label: "Ultra-Fast queue",
    summary: "Eight pull requests are waiting. Checks run on group tips; the commits in between say so.",
    steps: [
      ["unrun", "UNRUN · Ultra-Fast Mode", "#41, #42 and #43 join a group. No checks are dispatched for them individually."],
      ["unsafe", "Checking", "Group tip #44 (d4000004) runs every required check."],
      ["unsafe", "Checking", "#45 edits a protected path, so it runs on its own."],
      ["safe", "Safe head · verified", "When the tip passes, safe head advances. An UNRUN revision is never cached or marked passed."]
    ],
    note: "If the tip fails, bisection probes the UNRUN revisions and labels each probe as originally UNRUN."
  },
  {
    id: "cache",
    label: "Cache triage",
    summary: "Smithers sorts cache events: fix the fixable, quiet the expected, never silence a false hit.",
    steps: [
      ["pass", "Fixed by agent", "//packages/web:build missed three times on an unused CI_BUILD_URL. An agent narrows the input list; perturbed-input and cold controls confirm it."],
      ["unrun", "Silenced by model", "//packages/cli:version-stamp embeds GIT_SHA and misses every two or three commits. The model stops repeat investigations. You can reverse it."],
      ["failed", "Catastrophic · cannot be silenced", "A cold audit contradicts a cached pass. Smithers quarantines that cache generation and repairs main."]
    ]
  }
]

/** Where each of the three positions sits, in the order every screen answers. */
export const heads = [
  ["unsafe", "Unsafe head", "Where you can continue. Integrated inside Smithers; history here can still be reorganized. Never labeled passed."],
  ["safe", "Safe head", "What has deterministically passed. Every required check on this exact tree has a fresh pass or a verified reuse."],
  ["github", "GitHub main", "What actually reached GitHub. Fast-forwarded to safe head when you connect and approve. Never force-pushed."]
]

export const pillars = [
  ["Just your Git history", "One derivation folds the history and every new commit into private state. No infrastructure files in your repository."],
  ["An agent-managed tool belt", "System-call tracing, synchronous runtime guards, a loose language server and per-language plugins adapt as the stack changes."],
  ["Fast answers, deterministic proof", "Confidence sets how many failures surface early. Safe head still requires every check, and periodic cold audits bypass the cache."]
]

export const comparison = {
  columns: ["Usual CI", "Smithers CI"],
  rows: [
    ["Configuration", "YAML and path filters you maintain", "Derived from history, kept outside the repository"],
    ["Skipped work", "Silent or opaque skips", "UNRUN · Ultra-Fast Mode on every omitted revision"],
    ["Wrong shortcuts", "Found after a bad merge", "Trapped by live system-call and runtime guards"],
    ["A failure in the queue", "Manual reverts and re-queues", "Bisect, lock HEAD, reorg and rebase"]
  ]
}

export const knobs = [
  ["Confidence", "99%", "Target share of failing changes caught early on unsafe head. 100% runs every check early."],
  ["CI budget", "60 runner-min/day", "Guides optional work. Under queue pressure, Ultra-Fast Mode groups low-risk pull requests."]
]

/** Agent names and their icons in scripts/site/tools. */
export const agents = [["Claude Code", "claude-code.svg"], ["Codex", "codex.svg"], ["Cursor", "cursor.svg"], ["Gemini CLI", "gemini.svg"]]

/**
 * Blockquotes that render as copyable prompts. Each page must contain exactly
 * one blockquote starting with `lead`; the build fails with the page named.
 */
export const docPrompts = [
  { id: "benchmark", lead: "Optimize my build graph with Smithers CI",
    pages: ["docs/README.md", "docs/getting-started/quickstart.md"] },
  { id: "pnpm", lead: "Use $smithers-ci ", pages: ["docs/getting-started/affected.md"] },
  { id: "t3code", lead: "Preview T3 Code ", pages: ["docs/getting-started/affected.md"] }
]

/** The quickstart's "More agent prompts" list. */
export const agentPrompts = [
  ["worktree", "Try local worktrees", "Check whether this repo and installed Smithers version support local worktrees. Confirm APFS or Linux reflink support. Ask before creating one for my next task. If unsupported, stop."],
  ["setup", "Add to GitHub Actions", "Check this version supports smithers-ci check. Preview one step after install on my GitHub pull requests. Reuse .smithers and PACKAGE.ts. Keep current checks required. Show the diff before editing. Do not grant write permissions."],
  ["activate", "Switch after comparison", "Check that Smithers and the original checks agree on this pull request. If they do, show me the activation diff and rollback. Wait for approval before editing."],
  ["affected", "Run affected checks", "Use the existing Smithers workspace to list checks affected by my changes. Show me the plan and ask before running them with configured workers. Explain what ran and why."],
  ["resume", "Resume a benchmark", "Find the last local Smithers benchmark for this repo. Check whether this version supports resuming it. Ask before resuming, and explain if any inputs changed. Explain which checks must run again."],
  ["predict", "Evaluate predictive checks", "Check which prediction modes my installed Smithers CI supports. Explain what would run, what could be skipped and what data would leave this machine. Keep all required checks enabled. Ask before running a replay or contacting a model."],
  ["diagnose", "Investigate a failure", "Explain the first failing Smithers check on this revision and show how to reproduce it locally. Do not edit files."],
  ["rollback", "Undo setup", "Preview a rollback of the Smithers CI change. Preserve unrelated edits and wait for approval."]
]

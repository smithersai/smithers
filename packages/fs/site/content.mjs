// The page's words and numbers. Every statement here has to be true of smithersai/sfs at `commit`.
import { readFileSync } from "node:fs"

export const read = file => readFileSync(new URL(file, import.meta.url), "utf8").trim()

// The revision the prompt installs. Change it only to one whose macOS workflow passed.
export const commit = "163ec0ac143a5d42fafadbe1744bb5b99c493934"
export const prompt = read("prompt.txt").replaceAll("SFS_COMMIT", commit)

export const title = "Smithers FS | Stop copying your repo for every agent"
export const description = "Every branch is a folder on your Mac, and files that branches share are stored once. Free and open source."
export const headline = ["Stop copying your repo", "for every agent"]
export const lead = "Every branch is a folder, and a file that branches share is stored once. Dependencies and build output too."
export const copyLabel = "Copy install prompt"
export const promptNote = "Paste it into Claude Code or Codex, inside your repo. It installs sfs, then measures your repo both ways. No account, and nothing is uploaded."

// From smithersai/sfs, bench/results.md. Disk is in megabytes of distinct blocks for all three agents.
export const proof = {
  title: "Disk used by three agents",
  rows: [
    { label: "git worktree, with install", megabytes: 3413 },
    { label: "Smithers FS", megabytes: 1013 }
  ],
  note: "Three branches of hono, each with npm install, build and tests.",
  cost: "Installing took about twice as long.",
  source: ["How we measured", "https://github.com/smithersai/sfs/blob/main/bench/results.md"]
}

export const installs = {
  title: "What it installs",
  rows: [
    ["The program", "`sfs` and its server `sfsd` in `~/.local/bin`, built from the source in `~/.sfs-src`"],
    ["Your branches", "`~/s` shows them. `~/.sfs` holds their contents"],
    ["Zig 0.17.1", "The compiler for the build. If yours differs, the prompt asks first"],
    ["Your checkout", "Read, not changed"],
    ["Not needed", "No kernel extension, login item or admin rights"],
    ["To remove it", "Push your commits, because `~/.sfs` holds them. Then `sfs stop`, and delete `~/s`, `~/.sfs`, `~/.sfs-src` and the program"]
  ]
}

export const shared = {
  title: "node_modules, stored once",
  text: "Source is small. Dependencies and build output fill the disk. Files with the same contents share the same blocks in every branch, and idle branches give theirs back when the disk runs low."
}

export const day = {
  title: "A branch is a folder",
  text: "Git, GitHub and your editor work as they do in any checkout. Say yes when the prompt offers to edit AGENTS.md, and your next agents start here too.",
  lines: [
    ["mkdir ~/s/app/fix-login", "a new branch from origin's main"],
    ["cd ~/s/app/fix-login && claude", "one agent, one folder"],
    ["git push -u origin HEAD && gh pr create", "as before"],
    ["rm -rf ~/s/app/fix-login", "commits stay, edits wait 7 days in the trash"]
  ]
}

export const questions = [
  ["Why not git worktree?", "A worktree copies every file and needs its own install. Three of them took 3.4 GB in our benchmark. Three Smithers FS branches took 1.0 GB."],
  ["What gets slower?", "Work that touches many files. In our benchmark, installing took about twice as long, searching up to 1.6 times and building up to 1.5 times."],
  ["Does my code leave my machine?", "No. `sfs` talks only to your repo's own `origin`, with your Git credentials."],
  ["How does it mount without admin rights?", "`sfs` runs a small file server that only you can reach, and macOS mounts it like a network drive."],
  ["Where does it run?", "On macOS. Linux, Git LFS, submodules and `jj` are not supported in branch folders yet."],
  ["What does it cost?", "Nothing. It is open source under the MIT license, and nothing is for sale."]
]

export const close = "Try it on your repo"

/**
 * Whether the host's own tools stand for the toolchain a setup action asks
 * for. A request is satisfied only when the host reports the tool and its
 * version satisfies the requested version or version file; with no host tools
 * every explicit request stays unsatisfied. The forms read are a major, a
 * major and minor, an exact version, `x` or `*` wildcards, the comparators
 * `>=`, `>`, `<=`, `<`, `=`, `^` and `~` (space-separated, `||` between
 * alternatives), Node's `lts/*` and known LTS code names, Rust's `stable`, and
 * a version file the tree holds (`.nvmrc`, `.node-version`, `.python-version`,
 * `.tool-versions`, `go.mod`, `package.json` and the like). Anything else,
 * such as `latest`, `nightly` or a distribution, is never satisfied.
 *
 * @since 1.0.0
 */

/**
 * The versions of the host's tools, by tool: `node`, `pnpm`, `bun`, `go`, `python`, `rust`, `java`, `zig`, `ruby`,
 * `dotnet`.
 *
 * @category models
 * @since 1.0.0
 */
export type HostTools = Readonly<Record<string, string>>

/** The tool each setup action establishes. */
const TOOL_OF: ReadonlyArray<readonly [RegExp, string]> = [
  [/^actions\/setup-node$/, "node"],
  [/^actions\/setup-go$/, "go"],
  [/^actions\/setup-python$/, "python"],
  [/^actions\/setup-java$/, "java"],
  [/^actions\/setup-dotnet$/, "dotnet"],
  [/^pnpm\/action-setup$/, "pnpm"],
  [/^oven-sh\/setup-bun$/, "bun"],
  [/^denoland\/setup-deno$/, "deno"],
  [/^(?:dtolnay\/rust-toolchain|actions-rs\/toolchain)$/, "rust"],
  [/^(?:mlugg|goto-bus-stop)\/setup-zig$/, "zig"],
  [/^ruby\/setup-ruby$/, "ruby"],
  [/^astral-sh\/setup-uv$/, "uv"]
]

/** The inputs that name the version itself, and those that name a file holding it. */
const VERSION_INPUT = /^(?:[a-z]+-version|version|toolchain)$/
const VERSION_FILE_INPUT = /^(?:[a-z]+-version-file|version-file)$/

/** The names `.tool-versions` (asdf, mise) gives each tool. */
const ASDF: Readonly<Record<string, ReadonlyArray<string>>> = {
  node: ["nodejs", "node"],
  go: ["golang", "go"],
  python: ["python"],
  java: ["java"],
  dotnet: ["dotnet", "dotnet-core"],
  pnpm: ["pnpm"],
  bun: ["bun"],
  deno: ["deno"],
  rust: ["rust"],
  zig: ["zig"],
  ruby: ["ruby"],
  uv: ["uv"]
}

/** Node's LTS lines by code name. */
const LTS: Readonly<Record<string, number>> = {
  argon: 4,
  boron: 6,
  carbon: 8,
  dubnium: 10,
  erbium: 12,
  fermium: 14,
  gallium: 16,
  hydrogen: 18,
  iron: 20,
  jod: 22,
  krypton: 24
}

/**
 * The tool a setup action establishes, or `null` when it establishes none this module knows.
 *
 * @category toolchains
 * @since 1.0.0
 * @throws {never}
 */
export const toolOf = (action: string): string | null => TOOL_OF.find(([pattern]) => pattern.test(action))?.[1] ?? null

/**
 * The first version a tool reports (`go version go1.26.0 darwin/arm64` is `1.26.0`), with a prerelease suffix such as
 * `-nightly` kept, or `null`.
 *
 * @category toolchains
 * @since 1.0.0
 * @throws {never}
 */
export const versionIn = (output: string): string | null =>
  /(\d+(?:\.\d+)*(?:-[0-9A-Za-z.]+)?)/.exec(output)?.[1] ?? null

type Parts = ReadonlyArray<number>

const numbers = (version: string): Parts | null => {
  const core = /^v?(\d+(?:\.\d+)*)/.exec(version.trim())
  return core === null ? null : core[1]!.split(".").map(Number)
}

const compare = (a: Parts, b: Parts): number => {
  for (let at = 0; at < Math.max(a.length, b.length, 3); at += 1) {
    const difference = (a[at] ?? 0) - (b[at] ?? 0)
    if (difference !== 0) return difference
  }
  return 0
}

/** A partial version's parts before its first wildcard, or `null` when it is not one. */
const partial = (written: string): Parts | null => {
  const pieces = written.replace(/^v/, "").split(".")
  const wild = pieces.findIndex((piece) => /^[xX*]$/.test(piece))
  const given = wild < 0 ? pieces : pieces.slice(0, wild)
  // Only wildcards may follow a wildcard: `24.x.x`, never `24.x.1`.
  if (wild >= 0 && !pieces.slice(wild).every((piece) => /^[xX*]$/.test(piece))) return null
  return given.every((piece) => /^\d+$/.test(piece)) ? given.map(Number) : null
}

/** The version one past `parts` at its last given part: `24.22` is followed by `24.23`. */
const bump = (parts: Parts, at: number): Parts => [...parts.slice(0, at), parts[at]! + 1]

const prefixed = (host: Parts, parts: Parts): boolean => parts.every((part, at) => host[at] === part)

/** Whether `host` satisfies one comparator such as `>=20`, `^24`, `~24.22` or `24.x`. */
const comparator = (written: string, host: Parts): boolean => {
  // A comparator is never empty, so the pattern always matches.
  const found = /^(>=|<=|>|<|=|\^|~)?\s*(.+)$/.exec(written)!
  const operator = found[1] ?? ""
  const parts = partial(found[2]!)
  if (parts === null) return false
  if (parts.length === 0) return operator === "" || operator === ">=" || operator === "="
  switch (operator) {
    case "":
    case "=":
      return prefixed(host, parts)
    case ">=":
      return compare(host, parts) >= 0
    case "<":
      return compare(host, parts) < 0
    case ">":
      return parts.length >= 3 ? compare(host, parts) > 0 : compare(host, bump(parts, parts.length - 1)) >= 0
    case "<=":
      return parts.length >= 3 ? compare(host, parts) <= 0 : compare(host, bump(parts, parts.length - 1)) < 0
    case "~":
      return compare(host, parts) >= 0 && compare(host, bump(parts, Math.min(parts.length, 2) - 1)) < 0
    default: {
      // `^`: the first non-zero part is fixed.
      const fixed = parts.findIndex((part) => part !== 0)
      const at = fixed < 0 ? parts.length - 1 : fixed
      return compare(host, parts) >= 0 && compare(host, bump(parts, at)) < 0
    }
  }
}

/**
 * Whether a host's version of `tool` satisfies a requested version.
 *
 * @category toolchains
 * @since 1.0.0
 * @throws {never}
 */
export const satisfies = (tool: string, requested: string, hostVersion: string): boolean => {
  const spec = requested.trim().toLowerCase()
  const prerelease = /-/.test(hostVersion)
  if (tool === "rust" && spec === "stable") return !prerelease && numbers(hostVersion) !== null
  const host = numbers(hostVersion)
  if (host === null || spec.length === 0) return false
  if (tool === "node" && /^lts(?:\/\*)?$/.test(spec)) return host[0]! >= 18 && host[0]! % 2 === 0
  const codename = /^lts\/([a-z]+)$/.exec(spec)
  if (tool === "node" && codename !== null) return LTS[codename[1]!] === host[0]
  const normalized = tool === "go" ? spec.replace(/^go(?=\d)/, "") : spec
  // A comparator set may leave a space after its operator (`>= 20`).
  const alternatives = normalized.split("||").map((alternative) =>
    alternative.trim().replace(/(>=|<=|>|<|=|\^|~)\s+/g, "$1").split(/\s+/)
  )
  return alternatives.some((set) => set.every((written) => written.length > 0 && comparator(written, host)))
}

const firstLine = (content: string): string | null =>
  content.split(/\r?\n/).map((line) => line.replace(/#.*$/, "").trim()).find((line) => line.length > 0) ?? null

/** The version a file names for `tool`, or `null` when it names none this module reads. */
const versionFrom = (path: string, content: string, tool: string): string | null => {
  const base = path.slice(path.lastIndexOf("/") + 1)
  if (base === "go.mod" || base === "go.work") {
    const toolchain = /^toolchain\s+go(\S+)\s*$/m.exec(content)
    return toolchain?.[1] ?? /^go\s+(\S+)\s*$/m.exec(content)?.[1] ?? null
  }
  if (base === ".tool-versions") {
    const names = ASDF[tool]!
    const line = content.split(/\r?\n/).map((entry) => entry.trim().split(/\s+/)).find(([name]) =>
      names.includes(name!)
    )
    return line?.[1] ?? null
  }
  if (base === "package.json") {
    try {
      const parsed = JSON.parse(content) as { volta?: { node?: unknown }; engines?: { node?: unknown } }
      const written = tool === "node" ? parsed.volta?.node ?? parsed.engines?.node : undefined
      return typeof written === "string" ? written : null
    } catch {
      return null
    }
  }
  return firstLine(content)
}

/**
 * Whether the host stands for one request of a setup action (`node-version=24`, `node-version-file=.nvmrc`): the
 * action establishes a known tool, the input names its version or a version file the tree holds, and the host's
 * version of the tool satisfies it. Without host tools nothing is satisfied.
 *
 * @category toolchains
 * @since 1.0.0
 * @throws {never}
 */
export const satisfiedBy = (
  action: string,
  request: string,
  tree: ReadonlyMap<string, string>,
  hostTools: HostTools | undefined
): boolean => {
  const tool = toolOf(action)
  const equals = request.indexOf("=")
  const input = request.slice(0, equals)
  const value = request.slice(equals + 1).trim()
  const host = tool === null ? undefined : hostTools?.[tool]
  if (tool === null || host === undefined || value.includes("\n") || value.includes(",")) return false
  const file = VERSION_FILE_INPUT.test(input) || (tool === "ruby" && /^\.(?:ruby|tool)-versions?$/.test(value))
  if (file) {
    const path = value.replace(/^\.\//, "")
    const content = tree.get(path)
    const written = content === undefined || content.startsWith("blob:") ? null : versionFrom(path, content, tool)
    return written !== null && satisfies(tool, written, host)
  }
  return VERSION_INPUT.test(input) && satisfies(tool, value, host)
}

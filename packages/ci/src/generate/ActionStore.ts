/**
 * Carry the cache entries the imported job explicitly restores and saves.
 * Keep them apart from build records so unchanged entries need no upload.
 *
 * @since 1.0.0
 */

import * as Yaml from "./Yaml.vibe"

const step = (entries: ReadonlyArray<Yaml.Entry>) => Yaml.item(Yaml.mapping(entries))

// Cache.vibe writes immutable entries under the digests of the path list and key.
// A job that keys on every commit must not send its entire history on every push.
// Only stage a view in the runner's disposable state directory, after a successful
// run. Move older entries aside on the same volume without copying tar files.
// Refuse links, partial writes and unexpected files. Local replays are unchanged.
const prepare = (node: string, limit: number) =>
  [
    "node_bin=" + node,
    "\"$node_bin\" --input-type=module <<'SMITHERS_STORE'",
    "import {createHash} from \"node:crypto\"",
    "import * as fs from \"node:fs/promises\"",
    "import {join} from \"node:path\"",
    "const state = join(process.env.RUNNER_TEMP, \"smithers-ci\")",
    "const store = join(state, \"actions-cache\")",
    "const directory = async path =>",
    "  (await fs.lstat(path).catch(() => null))?.isDirectory()",
    "if (!await directory(state)) process.exit(0)",
    "if (!await directory(store)) process.exit(0)",
    "const valid = name => /^[a-f0-9]{64}$/.test(name)",
    "const hash = data => createHash(\"sha256\").update(data).digest(\"hex\")",
    "const entries = []",
    "for (const group of await fs.readdir(store)) {",
    "  const root = join(store, group)",
    "  if (!valid(group) || !await directory(root)) process.exit(0)",
    "  for (const id of await fs.readdir(root)) {",
    "    const path = join(root, id)",
    "    if (!valid(id) || !await directory(path)) process.exit(0)",
    "    const files = await fs.readdir(path, {withFileTypes: true})",
    "    const allowed = [\"key\", \"home.tar\", \"temp.tar\", \"work.tar\"]",
    "    if (files.some(f => !f.isFile() || !allowed.includes(f.name)))",
    "      process.exit(0)",
    "    const key = join(path, \"key\")",
    "    if (files.length < 2 || hash(await fs.readFile(key)) !== id)",
    "      process.exit(0)",
    "    entries.push({group, id, time: (await fs.stat(path)).mtimeMs})",
    "  }",
    "}",
    "if (!entries.length) process.exit(0)",
    "entries.sort((a,b) => b.time - a.time || a.id.localeCompare(b.id))",
    "const keep = entries.slice(0, " + limit + ")",
    "const digest = hash(keep.map(e => e.group + e.id).sort().join(\"\"))",
    "if (process.env.RESTORED.endsWith(\"-\" + digest)) process.exit(0)",
    "if (keep.length < entries.length) {",
    "  const older = await fs.mkdtemp(join(state, \"older-\"))",
    "  for (const {group, id} of entries.slice(keep.length)) {",
    "    await fs.rename(join(store, group, id), join(older, group + id))",
    "  }",
    "  for (const group of await fs.readdir(store)) {",
    "    const path = join(store, group)",
    "    if (!(await fs.readdir(path)).length) await fs.rmdir(path)",
    "  }",
    "}",
    "await fs.appendFile(process.env.GITHUB_OUTPUT, \"digest=\"+digest+\"\\n\")",
    "SMITHERS_STORE",
    ""
  ].join("\n")

/**
 * The workflow's store uses the same runner and matrix isolation as build
 * records. An unavailable cache must never change a successful verdict.
 *
 * @category workflow
 * @since 1.0.0
 */
export const actionStore = (
  action: string,
  prefix: string,
  condition: string,
  node: string,
  limit: number
): { readonly before: ReadonlyArray<Yaml.Item>; readonly after: ReadonlyArray<Yaml.Item> } => {
  if (limit === 0) return { before: [], after: [] }
  const key = "actions-v1-" + prefix
  const path = Yaml.entry("path", "${{ runner.temp }}/smithers-ci/actions-cache")
  const optional = Yaml.entry("continue-on-error", true)
  const restore = Yaml.mapping([path, Yaml.entry("key", key + "${{ github.sha }}"), Yaml.entry("restore-keys", key)])
  const restored = Yaml.mapping([Yaml.entry("RESTORED", "${{ steps.restore_store.outputs.cache-matched-key }}")])
  const save = Yaml.mapping([
    path,
    Yaml.entry("key", key + "${{ github.sha }}-${{ steps.stage_store.outputs.digest }}")
  ])
  return {
    before: [
      step([
        Yaml.entry("id", "restore_store"),
        Yaml.entry("if", condition),
        Yaml.entry("uses", action.replace("/cache@", "/cache/restore@")),
        optional,
        Yaml.entry("with", restore)
      ])
    ],
    after: [
      step([
        Yaml.entry("name", "Select recent workflow cache entries"),
        Yaml.entry("id", "stage_store"),
        Yaml.entry("if", "steps.restore_store.outcome == 'success'"),
        optional,
        Yaml.entry("shell", "bash"),
        Yaml.entry("env", restored),
        Yaml.entry("run", prepare(node, limit))
      ]),
      step([
        Yaml.entry("if", "steps.stage_store.outputs.digest != ''"),
        Yaml.entry("uses", action.replace("/cache@", "/cache/save@")),
        optional,
        Yaml.entry("with", save)
      ])
    ]
  }
}

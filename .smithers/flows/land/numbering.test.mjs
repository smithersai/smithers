import { strict as assert } from "node:assert"
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { test } from "node:test"
import { jj, planNumbers, applyNumbers, prepareLane, checkNumbers, unique, decisions, migrations, migrationFile } from "./numbering.mjs"

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "devx-numbers-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  jj(root, ["git", "init", "."])
  jj(root, ["config", "set", "--repo", "user.name", "Devx Test"])
  jj(root, ["config", "set", "--repo", "user.email", "devx@example.invalid"])
  for (const path of [decisions, migrations]) mkdirSync(join(root, path), { recursive: true })
  writeFileSync(join(root, decisions, "0130-base.md"), "base\n")
  writeFileSync(join(root, migrations, "0075_base.ts"), "export default 75\n")
  writeFileSync(join(root, "apps/mvp/db/Database.ts"), 'import base from "./migrations/0075_base.ts"\nexport const migrations = { "0075_base": base }\n')
  writeFileSync(join(root, "apps/mvp/db/Database.test.ts"), 'test("existing", () => through("0076"))\n')
  jj(root, ["commit", "-m", "base"])
  jj(root, ["bookmark", "set", "published", "-r", "@-"])
  return root
}
function parallel(t) {
  const root = fixture(t)
  const base = jj(root, ["log", "-r", "published", "--no-graph", "-T", "commit_id"])
  writeFileSync(join(root, decisions, "0131-remote.md"), "remote\n")
  writeFileSync(join(root, migrations, "0076_remote.ts"), "export default 76\n")
  jj(root, ["commit", "-m", "remote"])
  jj(root, ["bookmark", "set", "published", "-r", "@-"])
  jj(root, ["new", base])
  writeFileSync(join(root, decisions, "0131-lane.md"), "# 0131: Lane\nSee 0131-lane.md and decision 0131 [0131].\n")
  writeFileSync(join(root, migrations, "0076_lane.ts"), "export default 76\n")
  writeFileSync(join(root, "apps/mvp/db/Database.ts"), 'import base from "./migrations/0075_base.ts"\nimport lane from "./migrations/0076_lane.ts"\nexport const migrations = { "0075_base": base, "0076_lane": lane }\n')
  writeFileSync(join(root, "apps/mvp/db/Database.test.ts"), 'test("existing", () => through("0076"))\ntest("0076_lane", () => { through("0075"); through("0076"); expect("76_lane") })\n')
  return root
}

test("repairs two parallel claims and only lane-added references; repeat is idempotent", (t) => {
  const root = parallel(t)
  const plan = planNumbers(root, "published")
  assert.deepEqual(plan.renames.map((entry) => entry.to), [`${decisions}/0132-lane.md`, `${migrations}/0077_lane.ts`])
  applyNumbers(root, plan)
  assert.equal(readFileSync(join(root, decisions, "0132-lane.md"), "utf8"), "# 0132: Lane\nSee 0132-lane.md and decision 0132 [0132].\n")
  assert.match(readFileSync(join(root, "apps/mvp/db/Database.ts"), "utf8"), /0077_lane/)
  assert.equal(readFileSync(join(root, "apps/mvp/db/Database.test.ts"), "utf8"), 'test("existing", () => through("0076"))\ntest("0077_lane", () => { through("0076"); through("0077"); expect("77_lane") })\n')
  assert.equal(existsSync(join(root, migrations, "0076_lane.ts")), false)
  assert.deepEqual(planNumbers(root, "published").renames, [])
  checkNumbers(root)
})

test("a longer or higher-numbered migration name that contains the renamed one is left alone", (t) => {
  const root = parallel(t)
  const line = (n) => `// ${n}_lane, ${n}_lane_v2, ${n}_lane-b, 1${n}_lane, "${n}_lane"\n`
  writeFileSync(join(root, "notes.ts"), line("0076"))
  applyNumbers(root, planNumbers(root, "published"))
  assert.equal(readFileSync(join(root, "notes.ts"), "utf8"), '// 0077_lane, 0076_lane_v2, 0076_lane-b, 10076_lane, "0077_lane"\n')
})

test("a lane of several commits renumbers each commit's own additions, so every commit stays valid on main", (t) => {
  const root = fixture(t)
  const base = jj(root, ["log", "-r", "published", "--no-graph", "-T", "commit_id"])
  writeFileSync(join(root, decisions, "0131-remote.md"), "remote\n")
  writeFileSync(join(root, migrations, "0076_remote.ts"), "export default 76\n")
  jj(root, ["commit", "-m", "remote"])
  jj(root, ["bookmark", "set", "published", "-r", "@-"])
  jj(root, ["new", base])
  // First commit: a decision and a migration that collide with main's.
  writeFileSync(join(root, decisions, "0131-first.md"), "# 0131: First\n")
  writeFileSync(join(root, migrations, "0076_first.ts"), "export default 76\n")
  writeFileSync(join(root, "apps/mvp/db/Database.test.ts"), 'test("existing", () => through("0076"))\ntest("0076_first", () => { through("0075"); through("0076") })\n')
  jj(root, ["commit", "-m", "first"])
  // Second commit: its own migration and decision, citing the first's.
  writeFileSync(join(root, decisions, "0132-second.md"), "# 0132: Second\nBuilds on [0131](0131-first.md).\n")
  writeFileSync(join(root, migrations, "0077_second.ts"), "// after 0076_first\n")
  jj(root, ["commit", "-m", "second"])
  const files = (rev, directory) => jj(root, ["file", "list", "-r", rev, directory]).split("\n").sort()
  const show = (rev, path) => jj(root, ["file", "show", "-r", rev, path])
  const renamed = prepareLane(root, "published")
  assert.deepEqual(renamed.map((entry) => entry.to), [`${decisions}/0132-first.md`, `${decisions}/0133-second.md`, `${migrations}/0077_first.ts`, `${migrations}/0078_second.ts`])
  // Each commit holds its own renamed files and none of the later commit's.
  assert.deepEqual(files("description(substring:first)", migrations), [`${migrations}/0075_base.ts`, `${migrations}/0077_first.ts`])
  assert.deepEqual(files("description(substring:first)", decisions), [`${decisions}/0130-base.md`, `${decisions}/0132-first.md`])
  assert.equal(show("description(substring:first)", "apps/mvp/db/Database.test.ts"), 'test("existing", () => through("0076"))\ntest("0077_first", () => { through("0076"); through("0077") })')
  assert.deepEqual(files("description(substring:second)", migrations), [`${migrations}/0075_base.ts`, `${migrations}/0077_first.ts`, `${migrations}/0078_second.ts`])
  assert.equal(show("description(substring:second)", `${decisions}/0133-second.md`), "# 0133: Second\nBuilds on [0132](0132-first.md).")
  assert.equal(show("description(substring:second)", `${migrations}/0078_second.ts`), "// after 0077_first")
  // Nothing conflicts, the second commit adds only its own files, and the working copy stays on the lane's head.
  assert.equal(jj(root, ["log", "-r", "conflicts()", "--no-graph", "-T", "commit_id"]), "")
  assert.deepEqual(jj(root, ["diff", "-r", "description(substring:second)", "--name-only"]).split("\n").sort(), [`${migrations}/0078_second.ts`, `${decisions}/0133-second.md`])
  assert.equal(jj(root, ["log", "-r", "@-", "--no-graph", "-T", "description"]).trim(), "second")
  assert.deepEqual(planNumbers(root, "published").renames, [])
})

test("older noncolliding migration moves after published head; preserves relative order", (t) => {
  const root = fixture(t)
  const base = jj(root, ["log", "-r", "published", "--no-graph", "-T", "commit_id"])
  writeFileSync(join(root, migrations, "0079_remote.ts"), "remote\n")
  jj(root, ["commit", "-m", "remote"])
  jj(root, ["bookmark", "set", "published", "-r", "@-"])
  jj(root, ["new", base])
  for (const id of ["0076", "0077"]) writeFileSync(join(root, migrations, `${id}_lane.ts`), `// ${id}_lane\n`)
  const plan = planNumbers(root, "published")
  assert.deepEqual(plan.renames.map((entry) => entry.next), [80, 81])
  applyNumbers(root, plan)
  assert.equal(readFileSync(join(root, migrations, "0080_lane.ts"), "utf8"), "// 0080_lane\n")
  assert.equal(readFileSync(join(root, migrations, "0081_lane.ts"), "utf8"), "// 0081_lane\n")
})

test("refuses editing or deleting any published migration before writes", (t) => {
  const root = parallel(t)
  writeFileSync(join(root, migrations, "0075_base.ts"), "changed\n")
  assert.throws(() => planNumbers(root, "published"), /Published migration is immutable/)
  assert.equal(existsSync(join(root, decisions, "0132-lane.md")), false)
  rmSync(join(root, migrations, "0075_base.ts"))
  assert.throws(() => planNumbers(root, "published"), /Published migration is immutable/)
})

test("same-slug collision is still allocated without overwriting main", (t) => {
  const root = parallel(t)
  writeFileSync(join(root, migrations, "0076_remote.ts"), "incoming different body\n")
  rmSync(join(root, migrations, "0076_lane.ts"))
  const plan = planNumbers(root, "published")
  assert.equal(plan.renames.find((entry) => entry.directory === migrations).to, `${migrations}/0077_remote.ts`)
})

test("checks duplicates and missing registration, ignores migration test files", (t) => {
  assert.throws(() => unique([`${decisions}/0131-a.md`, `${decisions}/0131-b.md`], decisions), /Duplicate/)
  unique([`${migrations}/0075_a.ts`, `${migrations}/0075_a.test.ts`], migrations)
  const root = fixture(t)
  writeFileSync(join(root, migrations, "0076_missing.ts"), "unregistered\n")
  assert.throws(() => checkNumbers(root), /Unregistered migration/)
})

test("allocation refuses an already duplicated target", (t) => {
  const root = fixture(t)
  writeFileSync(join(root, decisions, "0130-duplicate.md"), "duplicate\n")
  jj(root, ["bookmark", "set", "published", "-r", "@"])
  assert.throws(() => planNumbers(root, "published"), /Duplicate/)
})

test("historical comparison appendices and the two published 0038 records stay readable", () => {
  unique([`${decisions}/0002-local-first.md`, `${decisions}/0002-local-first-comparison.md`], decisions)
  unique([`${decisions}/0038-todo-retry.md`, `${decisions}/0038-offline-branch-conversations.md`], decisions)
  assert.throws(() => unique([`${decisions}/0038-todo-retry.md`, `${decisions}/0038-new.md`], decisions), /Duplicate/)
})

test("the repository has no new duplicate numbers or unregistered migrations", () => {
  checkNumbers(resolve(import.meta.dirname, "../../.."))
})


test("renumbering never follows a changed symlink outside its workspace", (t) => {
  const root = parallel(t)
  const outside = join(root, ".jj", "other-source.txt")
  writeFileSync(outside, "See 0076_lane\n")
  symlinkSync(outside, join(root, "linked-reference.txt"))
  const plan = planNumbers(root, "published")
  assert.throws(() => applyNumbers(root, plan), /symlink/)
  assert.equal(readFileSync(outside, "utf8"), "See 0076_lane\n")
  assert.equal(existsSync(join(root, migrations, "0076_lane.ts")), true)
})

const published = 'import { Effect } from "effect"\nimport { SqlClient } from "effect/sql"\n\n// Adds the column.\nexport default Effect.gen(function* () {\n  const sql = yield* SqlClient.SqlClient\n  yield* sql`ALTER TABLE m ADD COLUMN a integer`\n})\n'
const convertedText = 'import { SqlClient } from "effect/sql"\n\n// Adds the column.\nexport default effect {\n  const sql = try SqlClient.SqlClient\n  try sql`ALTER TABLE m ADD COLUMN a integer`\n}\n'

function converting(t, text = convertedText) {
  const root = fixture(t)
  writeFileSync(join(root, migrations, "0075_base.ts"), published)
  jj(root, ["commit", "-m", "real body"])
  jj(root, ["bookmark", "set", "published", "-r", "@-"])
  rmSync(join(root, migrations, "0075_base.ts"))
  writeFileSync(join(root, migrations, "0075_base.vibe"), text)
  return root
}

test("a published migration converted to VibeLang keeps its identity and takes no number", (t) => {
  const root = converting(t)
  assert.deepEqual(planNumbers(root, "published").renames, [])
})

test("a conversion that changes a statement is an edit, and refused", (t) => {
  const root = converting(t, convertedText.replace("integer", "text"))
  assert.throws(() => planNumbers(root, "published"), /Published migration is immutable/)
})

test("a conversion that keeps both files is a duplicate, and a renamed slug is an edit", (t) => {
  const both = converting(t)
  writeFileSync(join(both, migrations, "0075_base.ts"), published)
  assert.throws(() => planNumbers(both, "published"), /immutable|Duplicate/)
  const renamed = converting(t)
  rmSync(join(renamed, migrations, "0075_base.vibe"))
  writeFileSync(join(renamed, migrations, "0075_other.vibe"), convertedText)
  assert.throws(() => planNumbers(renamed, "published"), /Published migration is immutable/)
})

test("a migration identity is the same in either format, and only source modules have one", () => {
  assert.deepEqual(migrationFile("0076_native.vibe"), { name: "0076_native.vibe", id: 76, digits: "0076", slug: "native", stem: "0076_native", extension: ".vibe" })
  assert.equal(migrationFile("0076_native.ts").stem, "0076_native")
  for (const name of ["0076_native.d.vibe.ts", "0076_native.test.vibe", "0076_native.test.ts", "0076_a-b.ts", '0076_a"b.ts', "0076_a b.vibe"]) assert.equal(migrationFile(name), undefined)
  assert.throws(() => unique([`${migrations}/0076_a.ts`, `${migrations}/0076_b.vibe`], migrations), /Duplicate/)
  unique([`${migrations}/0076_a.ts`, `${migrations}/0077_b.vibe`], migrations)
  for (const name of ["00117_x.ts", "0076_a-b.vibe", "12_short.ts"]) assert.throws(() => unique([`${migrations}/${name}`], migrations), /Invalid migration name/)
})

test("renumbering keeps a new migration's format", (t) => {
  const root = parallel(t)
  rmSync(join(root, migrations, "0076_lane.ts"))
  writeFileSync(join(root, migrations, "0076_lane.vibe"), "export default 76\n")
  const plan = planNumbers(root, "published")
  assert.equal(plan.renames.find((entry) => entry.directory === migrations).to, `${migrations}/0077_lane.vibe`)
})

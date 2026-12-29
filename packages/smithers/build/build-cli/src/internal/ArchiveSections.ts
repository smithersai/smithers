/**
 * An archive of many files that is unpacked by several processes at once.
 *
 * It is one ordinary archive, which any tar reads from its start. Only its
 * members stand in an order: every directory first, then the files in a few
 * runs of about equal cost, so that each run can be read by itself. A file
 * with several names is one run's, because a name that is a link to another
 * is unpacked after the one it links to.
 *
 * @since 1.0.0
 */

import type * as NodeFs from "node:fs"

/** The bytes in one block of an archive: every member starts at a multiple of it. */
const block = 512

/** Fewer files than this are unpacked by one process before a second has started. */
const fewest = 2_048

/** The runs of files. A machine of a CI has two to four cores, and the archive of its home is unpacked meanwhile. */
const runs = 3

/** What a file costs to make, in the bytes it takes as long to write. */
const making = 65_536

/**
 * The members of an archive in the order of its sections, and the index of
 * the first member of each.
 *
 * @category models
 * @since 1.0.0
 */
export interface Arranged {
  readonly names: ReadonlyArray<string>
  readonly firsts: ReadonlyArray<number>
}

/**
 * Orders the members of an archive into sections, or answers `undefined`
 * where one process unpacks it as fast or only one can: there are few files,
 * no directory, or one its own user may not write in, which would hold from
 * the moment the first section is unpacked. `lstat` answers what is at a name.
 *
 * @category archiving
 * @since 1.0.0
 */
export const arrange = (
  names: ReadonlyArray<string>,
  lstat: (name: string) => NodeFs.Stats | undefined
): Arranged | undefined => {
  if (names.length < fewest) return undefined
  const directories: Array<string> = []
  const files: Array<{ readonly name: string; readonly cost: number; readonly file: string | undefined }> = []
  let whole = 0
  for (const name of names) {
    const stats = lstat(name)
    if (stats === undefined) return undefined
    if (stats.isDirectory()) {
      if ((stats.mode & 0o300) !== 0o300) return undefined
      directories.push(name)
      continue
    }
    const cost = making + stats.size
    whole += cost
    files.push({ name, cost, file: stats.nlink > 1 ? `${stats.dev}:${stats.ino}` : undefined })
  }
  // The first section is unpacked before the others, so it must hold directories alone.
  if (files.length < fewest || directories.length === 0) return undefined
  const parts: ReadonlyArray<Array<string>> = Array.from({ length: runs }, () => [])
  const runOf = new Map<string, number>()
  let before = 0
  for (const { cost, file, name } of files) {
    const next = Math.min(runs - 1, Math.floor(before * runs / whole))
    before += cost
    const run = file === undefined ? next : runOf.get(file) ?? next
    if (file !== undefined) runOf.set(file, run)
    parts[run]!.push(name)
  }
  const sections = [directories, ...parts].filter((part) => part.length > 0)
  const firsts: Array<number> = []
  let first = 0
  for (const section of sections) {
    firsts.push(first)
    first += section.length
  }
  return { names: sections.flat(), firsts }
}

/**
 * The block each section starts at, from what `tar -vR` wrote as it made the
 * archive: a line for each member, with the block its header, and any
 * extended header before that, starts at. `undefined` when it wrote anything
 * else.
 *
 * @category archiving
 * @since 1.0.0
 */
export const starts = (arranged: Arranged, index: string): ReadonlyArray<number> | undefined => {
  const lines = index.split("\n")
  if (lines.length !== arranged.names.length + 1) return undefined
  const found = arranged.firsts.map((first) => Number(/^block (\d+): /.exec(lines[first]!)?.[1]))
  return startsOf(found, Number.POSITIVE_INFINITY)
}

/**
 * The same blocks as they were kept beside an archive of `size` bytes, or
 * `undefined` when they cannot be its sections: the whole archive is then
 * unpacked by one process.
 *
 * @category archiving
 * @since 1.0.0
 */
export const startsOf = (value: unknown, size: number): ReadonlyArray<number> | undefined =>
  Array.isArray(value) && value.length > 1 && value.length <= runs + 1 && value[0] === 0 &&
    value.every((start, index) =>
      Number.isSafeInteger(start) && start * block < size && (index === 0 || start > value[index - 1])
    )
    ? value as ReadonlyArray<number>
    : undefined

/**
 * A shell function `section <stem> <start> <end>` that writes the bytes of one section of `<stem>.tar`, to its end
 * where `end` is empty. A tar that reads them from a pipe takes no bytes for an empty archive, and the pipe has the
 * status of that tar, so a read that fails leaves `<stem>.broken.<process>`, which {@link ended} answers for. Its name
 * is this script's alone: another build can unpack the same archive at once. An empty PATH adds no empty entry, which
 * would be the directory the script runs in.
 */
const section = "PATH=\"${PATH:+$PATH:}/usr/bin:/bin\"; section() { " +
  `{ dd bs=${block} skip="$2" count=0 2> /dev/null && ` +
  `if [ -n "$3" ]; then head -c "$((($3 - $2) * ${block}))"; else cat; fi; } < "$1.tar" || : > "$1.broken.$$"; }; `

/** Ends a script that read sections: with a failure where one of its parts, or the read of a section, failed. */
const ended = "[ ! -e \"$stem.broken.$$\" ] || failed=1; rm -f \"$stem.broken.$$\"; exit $failed"

/**
 * A shell script that lists every section of `$2.tar` at once, and
 * `$2.machine.tar` where there is one, into `$2.names` and
 * `$2.machine.names`. `$1` is tar and the starts follow. Each section is read
 * as {@link unpacking} reads it, so a name that is unpacked is a name that
 * was listed.
 *
 * @category archiving
 * @since 1.0.0
 */
export const listing = section +
  "tar=$1 stem=$2; shift 2; all= at=0; " +
  "{ [ ! -e \"$stem.machine.tar\" ] || \"$tar\" -tf \"$stem.machine.tar\" > \"$stem.machine.names\"; } & all=$!; " +
  "while [ $# -gt 0 ]; do " +
  "section \"$stem\" \"$1\" \"$2\" | \"$tar\" -tf - > \"$stem.names.$$.$at\" & all=\"$all $!\"; at=$((at + 1)); shift; " +
  "done; failed=0; for one in $all; do wait \"$one\" || failed=1; done; " +
  "n=0; : > \"$stem.names\"; while [ $n -lt $at ]; do " +
  "cat \"$stem.names.$$.$n\" >> \"$stem.names\" || failed=1; rm -f \"$stem.names.$$.$n\"; n=$((n + 1)); done; " +
  ended

/**
 * A shell script that unpacks `$2.tar` in `$3` and, at once, `$2.machine.tar`
 * in `$4` unless that is empty. `$1` is tar and the starts follow: `0` alone
 * for an archive with no sections. The directories are made first, by the
 * first section alone: two processes that each make the directories above
 * their files get in each other's way. That section is read once more at the
 * end, because a file made in a directory changes the directory's time. Any
 * part failing fails the whole.
 *
 * @category archiving
 * @since 1.0.0
 */
export const unpacking = section +
  "tar=$1 stem=$2 into=$3 home=$4; shift 4; " +
  "unpack() { if [ \"$1$2\" = 0 ]; then \"$tar\" -C \"$into\" -xpPf \"$stem.tar\" --delay-directory-restore; else " +
  "section \"$stem\" \"$1\" \"$2\" | \"$tar\" -C \"$into\" -xpPf - --delay-directory-restore; fi; }; " +
  "{ [ -z \"$home\" ] || \"$tar\" -C \"$home\" -xpf \"$stem.machine.tar\" --delay-directory-restore; } & all=$!; " +
  "first=$1 second=$2 failed=0; unpack \"$first\" \"$second\" || failed=1; shift; " +
  "while [ $# -gt 0 ]; do unpack \"$1\" \"$2\" & all=\"$all $!\"; shift; done; " +
  "for one in $all; do wait \"$one\" || failed=1; done; " +
  "[ -z \"$second\" ] || unpack \"$first\" \"$second\" || failed=1; " + ended

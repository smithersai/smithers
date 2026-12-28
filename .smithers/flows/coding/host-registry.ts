/** Compose the existing registry with its durable archive outside source. */
import * as ExecutionSnapshot from "@smthrs/registry/ExecutionSnapshot"
import * as Registry from "@smthrs/registry/Registry"
import { Effect, type FileSystem, Layer, type Path } from "effect"
import { randomUUID } from "node:crypto"
import { copyFile, lstat, mkdir, readdir, readFile, rename, rm, rmdir } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"

const missing = (error: NodeJS.ErrnoException) => {
  if (error.code === "ENOENT") return undefined
  throw error
}
const inspect = (path: string) => lstat(path).catch(missing)

/** A publisher's lease and scratch are not records. The process that made them removes them, so they stay put. */
const transient = (name: string) => /\.lock(?:$|\.)/.test(name) || name.startsWith(".snapshot-")

/** One retained file still under source, and where the host's archive keeps it. */
interface Move {
  readonly from: string
  readonly to: string
  /** The archive already holds these exact bytes, so only the source copy goes. */
  readonly held: boolean
}

/**
 * Every file under `from`, matched with its place under `to`. Archive names
 * are digests, so the same name with the same bytes is the same record. A name
 * that holds other bytes is refused before anything moves, and both copies stay.
 */
const plan = async (from: string, to: string): Promise<ReadonlyArray<Move>> => {
  const moves: Array<Move> = []
  for (const name of (await readdir(from)).filter((entry) => !transient(entry)).sort()) {
    const source = join(from, name), target = join(to, name)
    const old = (await inspect(source))!, present = await inspect(target)
    if (old.isDirectory() && (present === undefined || present.isDirectory())) {
      moves.push(...await plan(source, target))
      continue
    }
    if (!old.isFile() || (present !== undefined && !present.isFile())) {
      throw new Error(`Execution archive migration found an unsupported entry: ${source} (retained: ${target})`)
    }
    const held = present !== undefined
    if (held && !(await readFile(source)).equals(await readFile(target))) {
      throw new Error(
        `Execution archive migration conflicts with retained state: ${source} and ${target} hold different bytes. ` +
          "Keep the one you need, then start the host again"
      )
    }
    moves.push({ from: source, to: target, held })
  }
  return moves
}

/** A rename, or a copy published by rename when the state directory is on another filesystem. */
const move = async (from: string, to: string) => {
  await mkdir(dirname(to), { recursive: true, mode: 0o700 })
  try {
    await rename(from, to)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error
    const temporary = `${to}.${randomUUID()}.moving`
    try {
      await copyFile(from, temporary)
      await rename(temporary, to)
    } finally {
      await rm(temporary, { force: true })
    }
    await rm(from)
  }
}

// Only the archive directories move. Existing control journals, their codecs
// and their database locations are unchanged. The ordinary CLI publishes to the
// same source location, so entries can return after a host has moved them: each
// start merges what is there now. Every step is atomic and leaves each record in
// at least one place, so a restart after a crash finishes the rest.
export const relocateExecutionArchive = (sourceRoot: string, stateRoot: string) =>
  Effect.tryPromise({
    try: async () => {
      const archiveRoot = join(stateRoot, "registry")
      if (resolve(sourceRoot) === resolve(archiveRoot)) throw new Error("Execution archive must be outside source")
      const legacy = join(sourceRoot, ".flows")
      const info = await inspect(legacy)
      if (info === undefined) return
      if (!info.isDirectory() || info.isSymbolicLink()) {
        throw new Error(`Legacy execution archive is not a directory: ${legacy}`)
      }
      const moves: Array<Move> = [], emptied: Array<string> = []
      for (const kind of ["objects", "executions"]) {
        const from = join(legacy, kind), to = join(archiveRoot, ".flows", kind)
        const old = await inspect(from)
        if (old === undefined) continue
        if (!old.isDirectory() || old.isSymbolicLink()) {
          throw new Error(`Legacy execution archive is not a directory: ${from}`)
        }
        moves.push(...await plan(from, to))
        emptied.push(from)
      }
      // Objects come first, so a crash never leaves an execution whose objects were not moved.
      for (const { from, held, to } of moves) await (held ? rm(from) : move(from, to))
      for (const directory of emptied) await removeEmpty(directory)
    },
    catch: (error) => error instanceof Error ? error : new Error(String(error))
  })

/** Removes `directory` and the directories in it, deepest first, unless something new was written there. */
const removeEmpty = async (directory: string): Promise<void> => {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isDirectory() && !transient(entry.name)) await removeEmpty(join(directory, entry.name))
  }
  await rmdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOTEMPTY" && error.code !== "EEXIST" && error.code !== "ENOENT") throw error
  })
}

/**
 * The project registry over `sourceRoot`. With `repositoryFlows` false it
 * discovers nothing there: a hosted host serving the live checkout runs only
 * its bundled and system flows, because the checkout holds agent edits.
 */
export const layer = (
  sourceRoot: string,
  stateRoot: string,
  bodyPlatform: Layer.Layer<FileSystem.FileSystem | Path.Path>,
  repositoryFlows = true
) =>
  Layer.unwrap(Effect.gen(function*() {
    const snapshots = yield* ExecutionSnapshot.makeFileSystem({ root: join(stateRoot, "registry") })
    if (!repositoryFlows) return Registry.layerFromDescriptors([], [], snapshots).pipe(Layer.provide(bodyPlatform))
    yield* relocateExecutionArchive(sourceRoot, stateRoot)
    return Registry.layerProject({ root: sourceRoot, snapshots }).pipe(Layer.provide(bodyPlatform))
  })).pipe(Layer.orDie)

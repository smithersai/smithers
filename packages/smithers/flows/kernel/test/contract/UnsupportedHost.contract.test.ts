/**
 * The contract's other half: a bundle that provides every tag in the closed
 * Host list and supports none of them.
 *
 * `NodeHost`, `BunHost`, `BrowserHost`, and `TestHost` between them declare
 * almost everything as supported, so the suite's "declared unsupported" arm —
 * and the three error shapes `errorCode` has to normalize — would otherwise go
 * unasserted. A serverless or locked-down bundle looks exactly like this.
 */
import * as NodeChildProcessSpawner from "@effect/platform-node/NodeChildProcessSpawner"
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import * as NodePath from "@effect/platform-node/NodePath"
import * as BrowserJj from "@smthrs/jj/browser/BrowserJj"
import { Effect, FileSystem, Layer, Path, PlatformError, Sink, Stream } from "effect"
import { ChildProcessSpawner, make as makeSpawner } from "effect/process/ChildProcessSpawner"
import * as CommandLine from "../../src/CommandLine.ts"
import * as HttpClient from "../../src/HttpClient.ts"
import { runHostContract } from "./HostContract.ts"

/**
 * A bundle with no way to start a process still provides the tag; it just
 * fails every spawn in the error channel, the way a Smithers service reports an
 * unsupported capability.
 */
const layerSpawnerUnsupported: Layer.Layer<ChildProcessSpawner> = Layer.succeed(ChildProcessSpawner)(
  makeSpawner((command) =>
    Effect.fail(
      PlatformError.systemError({
        _tag: "NotFound",
        module: "UnsupportedHost",
        method: "spawn",
        description: `no process host for \`${CommandLine.render(command)}\``
      })
    )
  )
)

const unavailableFileSystemError = (method: string) =>
  PlatformError.systemError({
    _tag: "NotFound",
    module: "UnsupportedHost",
    method,
    description: "filesystem is unavailable on this host"
  })

const unavailableFileSystem = (method: string) => Effect.fail(unavailableFileSystemError(method))

const layerFileSystemUnsupported = Layer.succeed(
  FileSystem.FileSystem,
  FileSystem.makeNoop({
    access: () => unavailableFileSystem("access"),
    copy: () => unavailableFileSystem("copy"),
    copyFile: () => unavailableFileSystem("copyFile"),
    chmod: () => unavailableFileSystem("chmod"),
    chown: () => unavailableFileSystem("chown"),
    glob: () => unavailableFileSystem("glob"),
    exists: () => unavailableFileSystem("exists"),
    link: () => unavailableFileSystem("link"),
    lstat: () => unavailableFileSystem("lstat"),
    makeDirectory: () => unavailableFileSystem("makeDirectory"),
    makeTempDirectory: () => unavailableFileSystem("makeTempDirectory"),
    makeTempDirectoryScoped: () => unavailableFileSystem("makeTempDirectoryScoped"),
    makeTempFile: () => unavailableFileSystem("makeTempFile"),
    makeTempFileScoped: () => unavailableFileSystem("makeTempFileScoped"),
    open: () => unavailableFileSystem("open"),
    readDirectory: () => unavailableFileSystem("readDirectory"),
    readDirectoryEntries: () => unavailableFileSystem("readDirectoryEntries"),
    readFile: () => unavailableFileSystem("readFile"),
    readFileString: () => unavailableFileSystem("readFileString"),
    readLink: () => unavailableFileSystem("readLink"),
    realPath: () => unavailableFileSystem("realPath"),
    remove: () => unavailableFileSystem("remove"),
    rename: () => unavailableFileSystem("rename"),
    sink: () => Sink.fail(unavailableFileSystemError("sink")),
    stat: () => unavailableFileSystem("stat"),
    stream: () => Stream.fail(unavailableFileSystemError("stream")),
    symlink: () => unavailableFileSystem("symlink"),
    truncate: () => unavailableFileSystem("truncate"),
    utimes: () => unavailableFileSystem("utimes"),
    watch: () => Stream.fail(unavailableFileSystemError("watch")),
    writeFile: () => unavailableFileSystem("writeFile"),
    writeFileString: () => unavailableFileSystem("writeFileString")
  })
)

const basePath = Effect.runSync(Effect.provide(Path.Path, Path.layer))

/** A `Path` that has no file URL scheme to resolve, the way a VFS host does. */
const layerPathUnsupported: Layer.Layer<Path.Path> = Layer.succeed(Path.Path)({
  ...basePath,
  fromFileUrl: () => {
    throw { _tag: "NoFileUrls" }
  }
})

runHostContract(
  "UnsupportedHost",
  Layer.mergeAll(
    layerFileSystemUnsupported,
    layerPathUnsupported,
    layerSpawnerUnsupported,
    BrowserJj.layerUnsupported,
    HttpClient.layerNoop()
  ),
  {
    // A `PlatformError` carries its code as `reason._tag`.
    fileSystem: { expected: "failure", code: "NotFound" },
    // A thrown tagged value carries it as a bare `_tag`.
    path: { expected: "failure", code: "NoFileUrls" },
    childProcess: { expected: "failure", code: "NotFound" },
    jj: { expected: "failure", code: "not_installed" },
    httpClient: { expected: "failure", code: "TransportError" }
  }
)

/** A host that starts processes but refuses pipelines, as the adaptation guide's example declares. */
const layerSpawnerWithoutPipelines = Layer.effect(
  ChildProcessSpawner,
  Effect.map(ChildProcessSpawner, (spawner) =>
    makeSpawner((command) =>
      command._tag === "PipedCommand"
        ? Effect.fail(PlatformError.badArgument({
          module: "NoPipelineHost",
          method: "spawn",
          description: "pipelines are unsupported"
        }))
        : spawner.spawn(command)
    ))
).pipe(
  Layer.provide(NodeChildProcessSpawner.layer),
  Layer.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer))
)

runHostContract(
  "NoPipelineHost",
  Layer.mergeAll(
    layerFileSystemUnsupported,
    layerPathUnsupported,
    layerSpawnerWithoutPipelines,
    BrowserJj.layerUnsupported,
    HttpClient.layerNoop()
  ),
  {
    fileSystem: { expected: "failure", code: "NotFound" },
    path: { expected: "failure", code: "NoFileUrls" },
    childProcess: { expected: "success", pipeline: { expected: "failure", code: "BadArgument" } },
    jj: { expected: "failure", code: "not_installed" },
    httpClient: { expected: "failure", code: "TransportError" }
  }
)

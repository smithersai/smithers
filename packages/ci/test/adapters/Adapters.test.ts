import { describe, expect, it } from "@effect/vitest"
import type { ExecutionEvidence } from "@smthrs/targets/ExecutionEvidence"
import * as Effect from "effect/Effect"
import * as Fs from "node:fs"
import * as Http from "node:http"
import * as Path from "node:path"
import { lookupRecords, proofOf } from "../../src/adapters/Build.ts"
import { fileGenerations, makeCacheAuthority } from "../../src/adapters/Cache.ts"
import {
  certifiedBase,
  commitInfo,
  firstParents,
  git,
  isolate,
  materialize,
  patchOf,
  readBlob,
  readRef,
  writeBlob
} from "../../src/adapters/Git.ts"
import { fastForward, ProviderError, type RefApi, restApi } from "../../src/adapters/GitHubProvider.ts"
import { looseOverlay, makeToolbelt, planUnits, scanSource } from "../../src/adapters/Languages.ts"
import { run } from "../../src/adapters/Process.ts"
import { admit, observe, parseRecording } from "../../src/adapters/Recorder.ts"
import { makeRefAuthority, refsOf } from "../../src/adapters/RefAuthority.ts"
import { launch } from "../../src/adapters/Vm.ts"
import { answer, type Commit } from "../../src/chain/index.ts"
import * as DeriveFlow from "../../src/execution/DeriveFlow.ts"
import * as Line from "../../src/execution/Line.ts"
import * as VerifyFlow from "../../src/execution/VerifyFlow.ts"
import { CacheAuthorityError, RunnerError } from "../../src/ports/index.ts"
import { commitAt, HOST, proofFor, reseal, simpleWorld } from "../chain/harness.ts"
import { lineageFor, lineInit, observation, ports, repository, runner, store, temp } from "../execution/host.ts"

describe("GitHub settlement", () => {
  /** A branch that moves only by compare-and-set, like GitHub's refs without force. */
  const branchAt = (sha: string | null, options: { readonly loseAck?: boolean; readonly moveTo?: string } = {}) => {
    let current = sha
    const api: RefApi = {
      read: () => Effect.succeed(current),
      update: (_, next) =>
        Effect.gen(function*() {
          current = options.moveTo ?? next
          if (options.loseAck === true) return yield* new ProviderError({ reason: "unavailable", detail: "lost" })
        })
    }
    return api
  }

  it.effect("fast-forwards only from the expected commit and reconciles a lost answer by reading the branch", () =>
    Effect.gen(function*() {
      expect(yield* fastForward(branchAt("a"), "main", "a", "b")).toEqual({ status: "advanced", reconciled: false })
      expect(yield* fastForward(branchAt("b"), "main", "a", "b")).toEqual({ status: "already" })
      expect(yield* fastForward(branchAt("x"), "main", "a", "b")).toEqual({ status: "diverged", actual: "x" })
      expect(yield* fastForward(branchAt("a", { loseAck: true }), "main", "a", "b")).toEqual({
        status: "advanced",
        reconciled: true
      })
      expect(yield* fastForward(branchAt("a", { loseAck: true, moveTo: "a" }), "main", "a", "b")).toEqual({
        status: "unknown",
        detail: "lost"
      })
      expect(yield* fastForward(branchAt("a", { loseAck: true, moveTo: "z" }), "main", "a", "b")).toEqual({
        status: "diverged",
        actual: "z"
      })
    }))

  it.effect("reads and moves refs over the REST API without force", () =>
    Effect.gen(function*() {
      const refs = new Map([["main", "a"], ["bad", "!"]])
      const seen: Array<string> = []
      const server = Http.createServer((request, response) => {
        let body = ""
        request.on("data", (chunk) => (body += chunk))
        request.on("end", () => {
          seen.push(`${request.method} ${request.url} ${request.headers.authorization} ${body}`)
          const branch = decodeURIComponent(request.url!.replace(/^.*\/heads\//, ""))
          if (branch === "down") return response.writeHead(503).end()
          if (branch === "junk") return response.writeHead(200).end("not json")
          if (branch === "bad") return response.writeHead(200).end(JSON.stringify({ object: {} }))
          if (request.method === "GET") {
            const sha = refs.get(branch)
            return sha === undefined
              ? response.writeHead(404).end()
              : response.writeHead(200).end(JSON.stringify({ object: { sha } }))
          }
          const { force, sha } = JSON.parse(body) as { readonly sha: string; readonly force: boolean }
          if (force !== false || refs.get(branch) !== "a") return response.writeHead(422).end()
          refs.set(branch, sha)
          response.writeHead(200).end("{}")
        })
      })
      yield* Effect.callback<void>((resume) => void server.listen(0, "127.0.0.1", () => resume(Effect.void)))
      const port = (server.address() as { readonly port: number }).port
      const api = restApi({ endpoint: `http://127.0.0.1:${port}/`, owner: "o", repo: "r", token: () => "t0k", fetch })
      expect(yield* fastForward(api, "main", "a", "b")).toEqual({ status: "advanced", reconciled: false })
      expect(yield* api.read("missing")).toBe(null)
      expect((yield* Effect.flip(api.read("down"))).detail).toBe("HTTP 503")
      expect((yield* Effect.flip(api.read("junk"))).reason).toBe("unavailable")
      expect((yield* Effect.flip(api.read("bad"))).detail).toBe("no sha")
      expect((yield* Effect.flip(api.update("main", "c"))).detail).toBe("HTTP 422")
      expect(seen[1]).toBe(`PATCH /repos/o/r/git/refs/heads/main Bearer t0k {"sha":"b","force":false}`)
      yield* Effect.sync(() => server.close())
      const offline = restApi({ endpoint: `http://127.0.0.1:${port}`, owner: "o", repo: "r", token: () => "t", fetch })
      expect((yield* Effect.flip(offline.read("main"))).reason).toBe("unavailable")
    }))
})

describe("the OS guard recorder (P10)", () => {
  // The trace smthrs-observe writes (native/observe.c): strace -f -y lines between its header and its end marker.
  const clean = [
    "100 +++ smthrs-observe 1 +++",
    "100 execve(\"/work/bin/test\", [\"test\"], 0x0) = ?",
    "100 openat(AT_FDCWD</work>, \"/work/src/a.ts\", O_RDONLY|O_CLOEXEC) = 3</work/src/a.ts>",
    "101 newfstatat(AT_FDCWD</work>, \"/work/src\", {st_mode=S_IFDIR|0755, ...}, 0) = 0",
    "101 getdents64(4</work/src>, 0x1, 4096) = 24",
    "100 +++ complete +++"
  ]
  const trace = (lines: ReadonlyArray<string>) => lines.join("\n")
  const armed = (lines: ReadonlyArray<string>) => parseRecording(trace(lines), { vm: true })
  const withCall = (line: string) => [...clean.slice(0, 5), line, clean[5]!]

  it("reads every call as the access it makes, and the processes the run started", () => {
    const recording = armed(clean)
    expect(recording).toMatchObject({ sensor: "smthrs-observe", why: null, vm: true, terminal: true, malformed: false })
    expect(recording.accesses).toEqual([
      { op: "exec", path: "/work/bin/test" },
      { op: "read", path: "/work/src/a.ts" },
      { op: "stat", path: "/work/src" },
      { op: "list", path: "/work/src" }
    ])
    expect(recording.children).toEqual([{ pid: 101, closed: true }])
    expect(
      armed([...withCall("100 openat(AT_FDCWD, \"/work/o\\x41\\101\\n\\\"\", O_WRONLY|O_CREAT, 0666) = 5")]).accesses
        .at(-1)
    )
      .toEqual({ op: "write", path: "/work/oAA\n\"" })
    expect(armed(withCall("100 renameat2(AT_FDCWD, \"/work/a\", AT_FDCWD, \"/work/b\", 0) = 0")).accesses.at(-1))
      .toEqual({ op: "write", path: "/work/a" })
    expect(armed(withCall("100 getdents64(7, 0x1, 4096) = 0")).accesses).toHaveLength(4)
    expect(armed(withCall("100 close(3) = 0")).accesses).toHaveLength(4)
  })

  it("admits only a complete recording inside its closure, and names every reason it refuses", () => {
    expect(admit(armed(clean), ["/work"])).toEqual({ reuse: true, prune: true, reasons: [] })
    const mutations: ReadonlyArray<readonly [string, ReadonlyArray<string>, string]> = [
      [
        "symlink read",
        withCall("100 openat(AT_FDCWD, \"/etc/passwd\", O_RDONLY) = 3</etc/passwd>"),
        "undeclared_read:/etc/passwd"
      ],
      ["directory listing", withCall("100 getdents64(5</home>, 0x1, 4096) = 0"), "undeclared_list:/home"],
      [
        "missing probe",
        withCall("100 newfstatat(AT_FDCWD, \"/opt/x\", 0x1, 0) = -1 ENOENT (No such file or directory)"),
        "undeclared_missing:/opt/x"
      ],
      ["child writer", withCall("102 unlinkat(AT_FDCWD, \"/tmp/x\", 0) = 0"), "undeclared_write:/tmp/x"],
      [
        "unrecorded",
        withCall("100 +++ unrecorded: a thread changed its directory +++"),
        "unrecorded:a thread changed its directory"
      ],
      ["rights", withCall("100 +++ rights: /usr/bin/sudo +++"), "unrecorded:rights /usr/bin/sudo"],
      ["spliced", [...clean, "100 openat(AT_FDCWD, \"/work/b\", O_RDONLY) = 3"], "malformed_transcript"],
      ["unknown", withCall("garbage"), "malformed_transcript"],
      ["unknown marker", withCall("100 +++ mystery +++"), "malformed_transcript"]
    ]
    for (const [name, lines, reason] of mutations) {
      const admitted = admit(armed(lines), ["/work"])
      expect([name, admitted.reuse, admitted.prune, admitted.reasons]).toEqual([name, false, false, [reason]])
    }
    const partial = admit(armed(clean.slice(0, 5)), ["/work"])
    expect(armed(clean.slice(0, 5)).children).toEqual([{ pid: 101, closed: false }])
    expect(partial.reasons).toEqual(["missing_terminal_marker", "incomplete_child:101"])
    expect(admit(parseRecording(trace(clean)), ["/work"]).reasons).toEqual(["vm_guard_disabled"])
    expect(armed([...clean.slice(0, 5), "100 +++ signal stops: 3 +++", clean[5]!]).malformed).toBe(false)
    expect(parseRecording("").why).toBe("no sensor record")
  })

  it("catches a symlink escape by the file the descriptor really opened", () => {
    // /work/link is inside the closure, but the kernel opened /etc/passwd through it.
    const escaped = armed(withCall("100 openat(AT_FDCWD</work>, \"/work/link\", O_RDONLY) = 3</etc/passwd>"))
    expect(escaped.accesses.slice(-2)).toEqual([{ op: "read", path: "/work/link" }, {
      op: "read",
      path: "/etc/passwd"
    }])
    expect(admit(escaped, ["/work"]).reasons).toEqual(["undeclared_read:/etc/passwd"])
    const relative = armed(withCall("100 openat(3</work/src>, \"../../etc/shadow\", O_RDONLY) = 4</etc/shadow>"))
    expect(admit(relative, ["/work"]).reasons).toEqual(["undeclared_read:/etc/shadow"])
  })

  it("resolves a relative path against its directory descriptor or the process's working directory", () => {
    const at = (line: string, options: { readonly cwd?: string } = {}) =>
      parseRecording(trace(withCall(line)), { vm: true, ...options })
    // Relative to a directory descriptor, never to the supervisor's own working directory.
    expect(at("100 openat(5</etc>, \"passwd\", O_RDONLY) = 3").accesses.at(-1)).toEqual({
      op: "read",
      path: "/etc/passwd"
    })
    expect(at("100 openat(5</work/src>, \"b.ts\", O_RDONLY) = 3").accesses.at(-1)).toEqual({
      op: "read",
      path: "/work/src/b.ts"
    })
    expect(at("100 newfstatat(AT_FDCWD</work>, \"../etc/hosts\", 0x1, 0) = 0").accesses.at(-1)).toEqual({
      op: "stat",
      path: "/etc/hosts"
    })
    // AT_FDCWD without an annotation resolves against the run's working directory, followed through chdir and forks.
    expect(at("100 openat(AT_FDCWD, \"a.ts\", O_RDONLY) = 3", { cwd: "/work/src" }).accesses.at(-1)).toEqual({
      op: "read",
      path: "/work/src/a.ts"
    })
    const moved = parseRecording(
      trace([
        ...clean.slice(0, 5),
        "100 chdir(\"/tmp\") = 0",
        "100 clone(child_stack=NULL, flags=CLONE_CHILD_SETTID) = 104",
        "104 openat(AT_FDCWD, \"x\", O_RDONLY) = 3",
        "100 fchdir(6</var>) = 0",
        "100 open(\"y\", O_RDONLY) = 3",
        clean[5]!
      ]),
      { vm: true, cwd: "/work" }
    )
    expect(moved.accesses.slice(-3)).toEqual([
      { op: "stat", path: "/tmp" },
      { op: "read", path: "/tmp/x" },
      { op: "read", path: "/var/y" }
    ])
    // With no known base, a relative path stays unresolved and is refused rather than guessed.
    const unknown = at("100 openat(9, \"secret\", O_RDONLY) = 3", { cwd: "/work" })
    expect(admit(unknown, ["/work"]).reasons).toEqual(["undeclared_read:secret"])
    expect(admit(at("100 openat(AT_FDCWD, \"a.ts\", O_RDONLY) = 3"), ["/work"]).reasons).toEqual([
      "undeclared_read:a.ts"
    ])
  })

  it("degrades to strace when the trace has no recorder header, and follows each process to its exit", () => {
    const strace = armed([
      "200 execve(\"/work/t\", [\"t\"], 0x0) = 0",
      "201 openat(AT_FDCWD, \"/work/a\", O_RDONLY) = 3",
      "201 +++ exited with 0 +++",
      "202 openat(AT_FDCWD, \"/work/b\", O_RDONLY) = 3",
      "202 +++ killed by SIGKILL +++",
      "203 openat(AT_FDCWD, \"/work/c\", O_RDONLY) = 3"
    ])
    expect(strace).toMatchObject({ sensor: "strace", why: "the trace has no smthrs-observe header", terminal: false })
    expect(strace.children).toEqual([{ pid: 201, closed: true }, { pid: 202, closed: true }, {
      pid: 203,
      closed: false
    }])
    expect(admit(strace, ["/work"]).reasons).toEqual([
      "degraded:strace:the trace has no smthrs-observe header",
      "missing_terminal_marker",
      "incomplete_child:203"
    ])
  })

  it.effect("runs a command as smthrs-observe runs it, and admits nothing when no observer records", () =>
    Effect.gen(function*() {
      const directory = temp("observer")
      const observer = Path.join(directory, "observe.sh")
      // The observer's own argv: <trace file> -- <command>...
      Fs.writeFileSync(
        observer,
        `#!/bin/sh\n[ "$2" = "--" ] || exit 2\nprintf '%s\\n' ${
          clean.map((line) => `'${line}'`).join(" ")
        } > "$1"\nshift 2\nexec "$@"\n`,
        { mode: 0o755 }
      )
      const recorded = yield* observe({ observer, argv: ["true"], cwd: directory, env: {}, vm: true })
      expect(recorded.code).toBe(0)
      expect(admit(recorded, ["/work"]).reuse).toBe(true)
      const refusing = Path.join(directory, "refuse.sh")
      Fs.writeFileSync(refusing, `#!/bin/sh\necho 'seccomp user notification is unavailable' >&2\nexit 126\n`, {
        mode: 0o755
      })
      const cannot = yield* observe({ observer: refusing, argv: ["true"], cwd: directory, env: {} })
      expect(cannot.code).toBe(126)
      expect(admit(cannot, ["/work"]).reasons[0]).toBe(
        "degraded:none:the observer cannot record here: seccomp user notification is unavailable"
      )
      const silent = Path.join(directory, "silent.sh")
      Fs.writeFileSync(silent, "#!/bin/sh\nexit 0\n", { mode: 0o755 })
      expect((yield* observe({ observer: silent, argv: ["true"], cwd: directory, env: {} })).why).toBe(
        "the observer wrote no trace"
      )
      const missing = yield* observe({
        observer: Path.join(directory, "absent"),
        argv: ["true"],
        cwd: directory,
        env: {}
      })
      expect(admit(missing, ["/work"]).reasons[0]).toMatch(/^degraded:none:the observer did not start/)
    }))
})

describe("adapter edges", () => {
  it.effect("git reports a missing binary, reads objects and refs, and materializes a private worktree", () =>
    Effect.gen(function*() {
      const root = temp("git")
      const repo = Path.join(root, "repo")
      const [first] = repository(repo, 2)
      const gitDir = Path.join(repo, ".git")
      expect((yield* Effect.flip(git(["status"], { env: { PATH: "/nonexistent" } }))).code).toBe(null)
      expect((yield* commitInfo(gitDir, first!.oid)).parents).toEqual([])
      expect(yield* patchOf(gitDir, first!.oid)).toContain("f0.txt")
      expect(yield* readBlob(gitDir, yield* writeBlob(gitDir, "note"))).toBe("note")
      expect((yield* Effect.flip(readRef(Path.join(root, "nothing"), "HEAD"))).code).toBe(128)
      const worktree = Path.join(root, "tree")
      yield* materialize(gitDir, first!.oid, worktree)
      expect(Fs.readdirSync(worktree).sort()).toEqual([".git", "f0.txt"])
      expect((yield* Effect.flip(run("node", ["\u0000"], { env: {} }))).detail).toContain("null bytes")
      // A child that exits before reading its input answers with its exit status, never an EPIPE that ends the host.
      const closed = yield* run(process.execPath, ["-e", "process.stdin.destroy(); process.exit(3)"], {
        env: {},
        input: "x".repeat(8 * 1024 * 1024)
      })
      expect(closed).toMatchObject({ code: 3, signal: null })
      const other = Path.join(root, "other")
      const [stranger] = repository(other, 1, () => "g.txt")
      yield* git(["fetch", "-q", other, "HEAD"], { gitDir })
      expect(yield* certifiedBase(gitDir, first!.oid, stranger!.oid, new Set([first!.oid]))).toBe(null)
    }))

  it.effect("git runs with upkeep and hooks off, whatever the repository configures", () =>
    Effect.gen(function*() {
      const repo = Path.join(temp("upkeep"), "repo")
      repository(repo, 1)
      const gitDir = Path.join(repo, ".git")
      const settings = [
        ["maintenance.auto", "true", "false"],
        ["gc.auto", "1", "0"],
        ["core.fsmonitor", "true", "false"],
        ["core.hooksPath", "own-hooks", "/dev/null"]
      ] as const
      for (const [key, configured, effective] of settings) {
        yield* git(["config", "--local", key, configured], { gitDir })
        expect([key, yield* git(["config", "--local", "--get", key], { gitDir })]).toEqual([key, configured])
        expect([key, yield* git(["config", "--get", key], { gitDir })]).toEqual([key, effective])
      }
    }))

  it.effect("the ref authority aborts an intent whose transaction git refuses", () =>
    Effect.gen(function*() {
      const root = temp("abort")
      const real = repository(Path.join(root, "repo"), 3)
      const gitDir = Path.join(root, "repo", ".git")
      const authority = makeRefAuthority({
        db: store().db,
        gitDir,
        lineage: "l",
        owner: "o",
        scratch: root,
        orderOf: () => 1
      })
      yield* authority.advance(null, real[2]!.oid)
      // The transaction must create this fence's recovery ref, which already exists: git refuses `create` of an
      // existing ref for every user, root included, where file modes would not stop root.
      yield* git(["update-ref", refsOf("l").recovery(1), real[0]!.oid], { gitDir })
      const lock = yield* authority.acquire({
        intent: "i",
        expected: real[2]!.oid,
        fence: 1,
        generation: 0,
        incident: "x",
        epoch: 0
      })
      // Dropping the tip replays nothing, so no cherry-pick (and no host Git's options or identity) is on the path:
      // the refused transaction is the only failure.
      expect((yield* Effect.flip(authority.replace(lock, "i", [real[2]!.oid]))).reason).toBe("expected_mismatch")
      expect(yield* readRef(gitDir, refsOf("l").managed)).toBe(real[2]!.oid)
      expect(yield* readRef(gitDir, refsOf("l").recovery(1))).toBe(real[0]!.oid)
    }))

  it.effect("the cache authority treats a malformed recurrence answer as uncertain", () =>
    Effect.gen(function*() {
      const authority = makeCacheAuthority({
        issuer: HOST,
        generations: fileGenerations(temp("generations"), "g"),
        ledgers: [],
        cleanups: [],
        agent: {
          proposeFix: () => Effect.fail(new CacheAuthorityError({ reason: "unavailable", key: "x" })),
          judge: () => Effect.succeed({ judgment: "inherent", rationale: "", modelDigest: null })
        },
        shadowOf: () => Effect.die("unused")
      })
      const reply = yield* authority.judge("k", {
        kind: "judgeBenignRecurrence",
        fingerprint: "f",
        commits: [],
        scopeDigest: "s"
      })
      expect(reply.payload).toEqual({ judgment: "uncertain", rationale: null, modelDigest: null })
    }))

  it("a proof records every status as it was run, and a lookup without a witness names none", () => {
    const key = "a".repeat(64)
    const target = (
      label: string,
      runStatus: "hit" | "failed" | "skipped",
      status: "reused" | "failed" | "skipped"
    ) => ({
      label,
      rule: "Shell.Test",
      runStatus,
      status,
      fresh: false,
      key,
      plannedKey: key,
      inputs: key,
      outputs: status === "reused" ? key : null,
      witness: null,
      dependencies: [],
      durationMs: 1
    })
    const evidence: ExecutionEvidence = {
      version: 1,
      session: "s",
      request: key,
      verb: "ci",
      patterns: ["//:a"],
      cold: false,
      ok: false,
      receipt: key,
      targets: [
        target("//:a", "hit", "reused"),
        target("//:b", "failed", "failed"),
        target("//:c", "skipped", "skipped")
      ],
      lookups: [{
        sequence: 0,
        session: "s",
        label: "//:b",
        rule: "Shell.Test",
        source: "classifier",
        keyClass: "planned",
        key,
        plannedKey: key,
        inputFingerprint: key,
        expectedReuse: true,
        outcome: "fenced",
        cause: { kind: "quarantined", fingerprint: key },
        publication: "not_applicable",
        witnessDigest: null
      }]
    }
    const subject = {
      lineage: "l",
      epoch: 0,
      oid: "o",
      tree: "t",
      parents: [],
      obligations: "o",
      graph: "g",
      plan: "p",
      inputs: "i",
      tools: "t",
      platform: "p",
      env: "e",
      rules: "r",
      trust: "t"
    }
    const proof = proofOf(evidence, {
      subject,
      units: [],
      required: [],
      issuer: HOST,
      issuedSeq: 0,
      fresh: false,
      observed: new Map(),
      proofs: []
    })
    expect(proof.rows.map((row) => [row.unit, row.tries, row.exit, row.failure === null])).toEqual([
      ["a", ["pass"], 0, true],
      ["b", ["fail"], 1, false],
      ["c", [], 0, true]
    ])
    expect(proof.processExit).toBe(1)
    const [lookup] = lookupRecords(evidence, {
      lineage: "l",
      epoch: 0,
      oid: "o",
      decisionId: "d",
      obligationOf: (u) => u
    })
    expect([lookup!.actualOutcome, lookup!.notReusedReason, lookup!.witnessDigest.length]).toEqual([
      "not_executed",
      null,
      64
    ])
  })

  it("the loose overlay omits only unimported dependencies of a module it can follow", () => {
    const resolve = (specifier: string) => specifier.replace("./", "")
    expect(looseOverlay({ id: "m", source: `import { a } from "./a"\n`, deps: ["a"], resolve })).toBe(null)
    expect(looseOverlay({ id: "m", source: `import { a } from "./a"\n`, deps: ["a", "b"], resolve })).toMatchObject({
      omits: ["b"],
      status: "proposed"
    })
    const root = new Map([["Cargo.toml", `[package]\nname = "core"\n[lib]\ncrate-type = ["staticlib"]\n`], [
      "go.mod",
      "go 1.23\n"
    ]])
    root.set("web/tsconfig.json", "{}")
    expect(planUnits(root, []).map((u) => [u.id, u.produces])).toEqual([
      ["ts-loose-lsp:web", []],
      ["rust-cargo:.", ["libcore"]],
      ["go-workspace:.", []]
    ])
  })

  it("the scanner blanks comments and orders violations on one line", () => {
    expect(scanSource("/* eval(x) */ const a = b[c]; eval(d)\n").map((v) => v.kind)).toEqual([
      "computed_access",
      "eval"
    ])
  })

  it.effect("the coarse plugin covers every command in shadow", () =>
    Effect.gen(function*() {
      const belt = makeToolbelt(() => Effect.succeed("{}"))
      const report = yield* belt.shadow(
        { pluginId: "coarse", version: "1.0.0", scope: ".", optionsDigest: "a".repeat(64), expectedFactKinds: [] },
        { files: [], commands: [{ id: "x", cwd: "a", run: "make" }], notes: [] }
      )
      expect(report).toEqual({ covered: ["x"], facts: ["coarse_command"] })
      const nothing = yield* belt.shadow(
        { pluginId: "zig-closure", version: "1.0.0", scope: ".", optionsDigest: "a".repeat(64), expectedFactKinds: [] },
        { files: ["a/go.mod"], commands: [{ id: "x", cwd: "a", run: "make" }], notes: [] }
      )
      expect(nothing).toEqual({ covered: [], facts: [] })
      const missing = yield* Effect.flip(belt.shadow(
        { pluginId: "nope", version: "1.0.0", scope: ".", optionsDigest: "a".repeat(64), expectedFactKinds: [] },
        { files: [], commands: [], notes: [] }
      ))
      expect(missing.reason).toBe("not installed: nope")
    }))

  it.effect("the VM guard keeps what the program writes to standard error", () =>
    Effect.gen(function*() {
      const root = temp("stderr")
      const entry = Path.join(root, "warn.mjs")
      Fs.writeFileSync(entry, `console.error("careful")\n`)
      const guarded = yield* launch({
        stateDir: root,
        entry,
        cwd: root,
        env: { PATH: String(process.env["PATH"]) },
        closure: { modules: [], reads: [], env: [], probes: [] }
      })
      expect([guarded.accepted, guarded.stderr]).toEqual([true, "careful\n"])
    }))

  it.effect("the store projects revoked proofs and fails a commit its database refuses", () =>
    Effect.gen(function*() {
      const init = lineInit()
      const lineage = lineageFor(init)
      const commits: Array<Commit> = [commitAt(0)]
      const db = store()
      const layer = ports(db, {
        observation: observation(simpleWorld(2), () => commits),
        runner: runner(db, lineage, () => null)
      })
      yield* DeriveFlow.deriveCommit(init, commits[0]!).pipe(Effect.provide(layer))
      const lost = yield* Effect.flip(
        VerifyFlow.verifyOnce(lineage).pipe(Effect.provide(ports(db, {
          runner: {
            ...runner(db, lineage, () => null),
            measure: (key) => Effect.fail(new RunnerError({ reason: "lost", key }))
          }
        })))
      )
      expect(lost.detail).toBe("runner:lost")
      const garbled = yield* VerifyFlow.verifyOnce(lineage).pipe(Effect.provide(ports(db, {
        runner: {
          ...runner(db, lineage, () => null),
          measure: (key, demand) => Effect.succeed(answer(key, demand.subject, HOST, { not: "a proof" }))
        }
      })))
      expect([garbled.outcome, garbled.facts]).toEqual(["denied", ["invalid_reply:measure"]])
      yield* VerifyFlow.leapfrog(lineage).pipe(Effect.provide(layer))
      // The next commit's proof reuses the first proof's results: every key either proof passed or reused under is
      // projected as a use, so quarantining a freshly produced key reaches the proof that produced it.
      commits.push(commitAt(1))
      yield* DeriveFlow.deriveCommit(init, commits[1]!).pipe(Effect.provide(layer))
      const first = (yield* db.journal.load(lineage))!.proofs[0]!.id
      const reusing = yield* VerifyFlow.verifyOnce(lineage).pipe(Effect.provide(ports(db, {
        runner: {
          ...runner(db, lineage, () => null),
          measure: (key, demand) =>
            Effect.gen(function*() {
              const current = (yield* Effect.orDie(db.journal.load(lineage)))!
              const proof = proofFor(
                current,
                "c1",
                (rows) => rows.map((row) => ({ ...row, status: "reused" as const, sourceProof: first })),
                { fresh: false }
              )
              return answer(key, demand.subject, HOST, reseal(proof))
            })
        }
      })))
      expect(reusing.outcome).toBe("verified")
      expect(db.db.prepare("SELECT COUNT(*) AS n FROM l1_uses").get()).toEqual({ n: 4 })
      const state = (yield* db.journal.load(lineage))!
      yield* Line.applyEvent(state, {
        tag: "Invalidated",
        evidence: { kind: "proof", oid: "c0", assumption: null, proof: state.proofs[0]!.id, keys: [] }
      }).pipe(Effect.provide(layer))
      // Revoking the first proof revokes the proof that reused its results too.
      expect(db.db.prepare("SELECT revoked FROM l1_proof").all()).toEqual([{ revoked: 1 }, { revoked: 1 }])
      db.db.exec("DROP TABLE l1_step")
      const refused = yield* Effect.flip(db.journal.commit({
        before: "x",
        state,
        verdict: null,
        decision: null,
        requests: [],
        facts: []
      }))
      expect(refused.reason).toBe("unavailable")
    }))

  it.effect("isolates and reads a shallow repository without rejecting shallow roots", () =>
    Effect.gen(function*() {
      const origin = temp("shallow-origin")
      yield* git(["init", "-q"], { cwd: origin })
      yield* git(["config", "user.email", "t@example.invalid"], { cwd: origin })
      yield* git(["config", "user.name", "t"], { cwd: origin })
      Fs.writeFileSync(Path.join(origin, "a.txt"), "1\n")
      yield* git(["add", "."], { cwd: origin })
      yield* git(["commit", "-qm", "c1"], { cwd: origin })
      Fs.writeFileSync(Path.join(origin, "a.txt"), "2\n")
      yield* git(["add", "."], { cwd: origin })
      yield* git(["commit", "-qm", "c2"], { cwd: origin })

      const shallow = Path.join(temp("shallow-clone"), "repo")
      yield* git(["clone", "--depth=1", `file://${origin}`, shallow, "-q"])
      const bare = Path.join(temp("shallow-bare"), "mirror.git")
      const head = yield* isolate(bare, shallow, "main")
      const info = yield* commitInfo(bare, head)
      const chain = yield* firstParents(bare, null, head)
      expect(info.oid).toBe(head)
      expect(info.parents).toEqual([])
      expect(chain).toEqual([head])
    }))
})

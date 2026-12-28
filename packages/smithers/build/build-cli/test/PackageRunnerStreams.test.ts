/**
 * What a run writes to its reader and what it stores: a cached test's output,
 * cut to what a cache entry may hold, a child repository's live view, and the
 * results no key may name.
 */
import * as Effect from "effect/Effect"
import { describe, expect, it } from "vitest"
import { executeEffect, ExecutionServices, executionServicesLive } from "../src/internal/PackageRunner.ts"
import * as PackageExec from "../src/PackageExec.ts"
import { runnerFixture } from "./helpers/PackageRunnerFixture.ts"

/** A terminal that keeps what is written to it. */
const terminal = () => {
  const text: Array<string> = []
  return { text, isTTY: false, columns: undefined, write: (part: string) => void text.push(part) }
}

describe("the output of a test in a child repository", () => {
  it("goes to the two pipes of the CLI, and the end of it again when the result answers", async () => {
    const { options } = await runnerFixture(
      `export const Package = S.Package({ targets: {
      command: S.Shell.Test({
        shell: "cat in.txt > report.txt; echo warned >&2; i=0; while [ $i -lt 12000 ]; do i=$((i+1)); echo line-$i; done",
        data: [S.file("//in.txt")],
        outFiles: ["report.txt"],
        sandbox: "none"
      })
    } })`,
      { "in.txt": "reported\n" },
      "",
      false
    )
    const run = async () => {
      const stdout = terminal()
      const stderr = terminal()
      const settings = {
        ...options,
        environment: { PATH: process.env["PATH"], SMTHRS_REPO_CHILD: "1" },
        stdout,
        stderr
      }
      const summary = await PackageExec.execute(await PackageExec.plan(settings), settings)
      return { status: summary.results[0]!.status, stdout: stdout.text.join(""), stderr: stderr.text.join("") }
    }
    const first = await run()
    expect(first.status).toBe("ran")
    expect(first.stdout).toContain("line-1\n")
    expect(first.stderr).toContain("warned")
    const second = await run()
    expect(second.status).toBe("hit")
    // 12,000 lines are more than an entry holds: the first are cut, and the last are there.
    expect(second.stdout).not.toContain("line-1\n")
    expect(second.stdout).toContain("line-12000")
    expect(second.stderr).toContain("warned")
  })
})

describe("a run on a host with no search path", () => {
  it("groups files as any other does", async () => {
    const { options } = await runnerFixture(
      `export const Package = S.Package({ targets: { command: S.Filegroup({ srcs: [S.file("//in.txt")] }) } })`,
      { "in.txt": "in\n" },
      "",
      false
    )
    const settings = { ...options, environment: {} }
    expect((await PackageExec.execute(await PackageExec.plan(settings), settings)).ok).toBe(true)
  })
})

describe("a target whose reads are observed", () => {
  it("is neither answered from nor stored under the key of its declared files", async () => {
    const { options, plan } = await runnerFixture(
      `const built = S.Shell.Build({ shell: "mkdir -p dir && echo built > dir/a.txt", outDirs: ["dir"], sandbox: "none" })
export const Package = S.Package({ targets: {
      built,
      command: S.Test({ expect: S.Files.digest(built), toBe: S.file("//digest.json") })
    } })`,
      {
        // sha256 of "built\n"
        "digest.json": JSON.stringify([{
          path: "dir/a.txt",
          digest: "56f6e6304d02d413bb7d5d463ac5cdc58551266dc7269b467fc385815f39b913"
        }])
      },
      "",
      false
    )
    const node = plan.nodes.get("//:command")!
    const observed = {
      ...node,
      observed: { key: "0".repeat(64), variables: {}, quiet: [], ignore: [], readAsData: [], byValue: [] }
    } as unknown as PackageExec.PackageNode
    const run = async (command: PackageExec.PackageNode) => {
      const summary = await Effect.runPromise(
        executeEffect({
          ...plan,
          nodes: new Map(plan.nodes).set(command.label, command),
          workList: plan.workList.map((each) => each.label === command.label ? command : each)
        }, options).pipe(
          Effect.provideService(ExecutionServices, {
            ...executionServicesLive,
            observer: () => ({ reason: "this host records nothing" })
          })
        )
      )
      const result = summary.results.find((each) => each.label === "//:command")!
      return result.error ?? result.status
    }
    expect(await run(observed)).toBe("ran")
    expect(await run(observed)).toBe("ran")
    // Nothing was stored for the plain target either, and what it stores answers no observed one.
    expect(await run(node)).toBe("ran")
    expect(await run(node)).toBe("hit")
    expect(await run(observed)).toBe("ran")
  })
})

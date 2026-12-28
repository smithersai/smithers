import * as Effect from "effect/Effect"
import { describe, expect, it } from "vitest"
import * as AwsSandbox from "../src/AwsSandbox/index.ts"

type Task = NonNullable<Awaited<ReturnType<AwsSandbox.Sdk["describeTasks"]>>["tasks"]>[number]

const arnPrefix = "arn:aws:ecs:us-east-1:123456789012"

/** An in-memory ECS whose tasks survive StopTask, as a crashed host leaves them. */
const fakeEcs = () => {
  const calls: Array<string> = []
  const tasks: Array<Task> = []
  const sdk: AwsSandbox.Sdk = {
    runTask: async (input) => {
      calls.push("runTask")
      const task: Task = {
        taskArn: `${arnPrefix}:task/cluster/${tasks.length + 1}`,
        taskDefinitionArn: `${arnPrefix}:task-definition/my-family:3`,
        startedBy: input.startedBy,
        tags: input.tags,
        lastStatus: "RUNNING",
        enableExecuteCommand: true,
        containers: [{ managedAgents: [{ name: "ExecuteCommandAgent", lastStatus: "RUNNING" }] }]
      }
      tasks.push(task)
      return { tasks: [task] }
    },
    describeTasks: async (input) => {
      calls.push("describeTasks")
      return { tasks: tasks.filter((task) => input.tasks.includes(task.taskArn ?? "")) }
    },
    listTasks: async (input) => {
      calls.push("listTasks")
      return { taskArns: tasks.flatMap((task) => task.startedBy === input.startedBy ? [task.taskArn ?? ""] : []) }
    },
    stopTask: async () => {
      calls.push("stopTask")
    },
    registerTaskDefinition: async (input) => {
      calls.push("registerTaskDefinition")
      return { taskDefinition: { taskDefinitionArn: `${arnPrefix}:task-definition/${input.family}:1` } }
    },
    listTaskDefinitions: async () => {
      calls.push("listTaskDefinitions")
      return { taskDefinitionArns: [] }
    },
    deregisterTaskDefinition: async (input) => {
      calls.push(`deregister ${input.taskDefinition}`)
    }
  }
  return { calls, sdk }
}

const common = { region: "us-east-1", cluster: "cluster", subnets: ["subnet-1"] }

const count = (calls: ReadonlyArray<string>, name: string) => calls.filter((call) => call === name).length

describe("AwsSandbox acquisition", () => {
  it("names the missing revision when a leftover task cannot be adopted", async () => {
    const { calls, sdk } = fakeEcs()
    const provider = AwsSandbox.make({ ...common, sdk, taskDefinition: "my-family" })
    await Effect.runPromise(Effect.scoped(provider.acquire("key")))
    const error = await Effect.runPromise(Effect.scoped(Effect.flip(provider.acquire("key"))))
    expect(error.code).toBe("unavailable")
    expect(error.message).toContain("taskDefinition my-family names no revision")
    expect(count(calls, "runTask")).toBe(1)
  })

  it("adopts a leftover task when the definition names its revision", async () => {
    const { calls, sdk } = fakeEcs()
    const provider = AwsSandbox.make({ ...common, sdk, taskDefinition: "my-family:3" })
    const first = await Effect.runPromise(Effect.scoped(provider.acquire("key")))
    const second = await Effect.runPromise(Effect.scoped(provider.acquire("key")))
    expect(second.remoteId).toBe(first.remoteId)
    expect(count(calls, "runTask")).toBe(1)
  })

  it.each([0, 1.5, 65_537])("refuses chunkBytes %s before any SDK call", async (chunkBytes) => {
    const { calls, sdk } = fakeEcs()
    const spawner = {} as AwsSandbox.ExecTransport["spawner"]
    const provider = AwsSandbox.make({ ...common, sdk, taskDefinition: "my-family:3", exec: { spawner, chunkBytes } })
    const error = await Effect.runPromise(Effect.scoped(Effect.flip(provider.acquire("key"))))
    expect(error.code).toBe("spawn_error")
    expect(calls).toEqual([])
  })

  it("stops on a repeated task-definition page token", async () => {
    const { calls, sdk } = fakeEcs()
    let pages = 0
    const provider = AwsSandbox.make({
      ...common,
      image: "node:22",
      taskRoleArn: "arn:aws:iam::123456789012:role/task",
      sdk: {
        ...sdk,
        listTaskDefinitions: async () => {
          pages++
          // Bounds the unfixed loop, which would otherwise never yield to the test timeout.
          if (pages > 2) throw new Error("read past the repeated token")
          return { taskDefinitionArns: [], nextToken: "a" }
        }
      }
    })
    const error = await Effect.runPromise(Effect.scoped(Effect.flip(provider.acquire("key"))))
    expect(error.code).toBe("unavailable")
    expect(error.message).toContain("repeated a page token")
    expect(pages).toBe(2)
    expect(count(calls, "runTask")).toBe(0)
    expect(calls.filter((call) => call.startsWith("deregister "))).toHaveLength(1)
  })
})

import { expect, it } from "@effect/vitest"
import { GraphBuildError } from "../src/GraphBuildError.ts"
import * as Planned from "../src/Planned.ts"

it("records array and tuple lengths as paths alongside indexed fields", () => {
  const files = Planned.make<{ readonly files: ReadonlyArray<string> }>("read").files
  // A planned list still fits the readonly element list accepted by action payloads.
  const payload: ReadonlyArray<string | Planned.Planned<string>> = files
  const first: Planned.Planned<string> | undefined = files[0]
  const pair = Planned.make<readonly [string, number]>("pair")
  const second: Planned.Planned<number> = pair[1]
  expect(Planned.reference(payload.length)).toEqual({ node: "read", path: ["files", "length"] })
  expect(Planned.reference(first)).toEqual({ node: "read", path: ["files", "0"] })
  expect(Planned.reference(second)).toEqual({ node: "pair", path: ["1"] })
  expect(Planned.reference(pair.length)).toEqual({ node: "pair", path: ["length"] })

  // TypeScript preserves the array surface. Computing still requires a resolved value.
  expect(() => payload.join(",")).toThrow(GraphBuildError)
  expect(() => [...files]).toThrow(GraphBuildError)
  expect(() => files.length * 2).toThrow(GraphBuildError)
  expect(files.length === 0).toBe(false)
})

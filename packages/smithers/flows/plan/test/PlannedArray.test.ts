import { expect, it } from "@effect/vitest"
import { GraphBuildError } from "../src/GraphBuildError.ts"
import * as Planned from "../src/Planned.ts"

it("keeps array and tuple lengths symbolic alongside indexed fields", () => {
  const files = Planned.make<{ readonly files: ReadonlyArray<string> }>("read").files
  const length: Planned.Planned<number> = files.length
  const first: Planned.Planned<string> | undefined = files[0]
  const pair = Planned.make<readonly [string, number]>("pair")
  const second: Planned.Planned<number> = pair[1]
  const size: Planned.Planned<2> = pair.length
  expect(Planned.reference(length)).toEqual({ node: "read", path: ["files", "length"] })
  expect(Planned.reference(first)).toEqual({ node: "read", path: ["files", "0"] })
  expect(Planned.reference(second)).toEqual({ node: "pair", path: ["1"] })
  expect(Planned.reference(size)).toEqual({ node: "pair", path: ["length"] })

  // @ts-expect-error Arithmetic needs a resolved array.
  expect(() => files.length * 2).toThrow(GraphBuildError)
  // @ts-expect-error Strict equality would silently take the wrong branch.
  expect(files.length === 0).toBe(false)
})

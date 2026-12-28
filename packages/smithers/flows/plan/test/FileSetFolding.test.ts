import { describe, expect, it } from "@effect/vitest"
import * as FileSet from "../src/FileSet.ts"

describe("FileSet.folded", () => {
  it("overlaps spellings that upper case alone keeps apart", () => {
    for (const [left, right] of [["\u03F4", "\u03B8"], ["\u1E9E", "\u00DF"]] as const) {
      expect(FileSet.overlaps(`${left}.txt`, `${right}.txt`)).toBe(true)
      expect(FileSet.overlaps({ _tag: "TreeArtifact", path: left }, `${right}/out.txt`)).toBe(true)
    }
  })

  it("commutes with splitting a path that holds a final sigma", () => {
    const segments = ["\u039F\u03A3", "\u03C3\u03C2", "a"]
    expect(FileSet.folded(segments.join("/"))).toBe(segments.map(FileSet.folded).join("/"))
  })
})

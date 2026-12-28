import { equal, ok } from "node:assert/strict"
import { test } from "node:test"
import { fullDataset, singleRow } from "./workloads.ts"

const rowCount = (dataset: string) => dataset.trim().split("\n").length

test("benchmark workloads measure different dataset sizes", () => {
  equal(rowCount(singleRow), 1)
  ok(rowCount(fullDataset) > 1)
})

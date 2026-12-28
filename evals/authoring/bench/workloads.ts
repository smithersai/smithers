import { readFileSync } from "node:fs"

/** Every row of the pilot dataset. */
export const fullDataset = readFileSync(new URL("../data/pilot-sft.jsonl", import.meta.url), "utf8")

/** The first row alone, to separate fixed cost from per-row cost. */
export const singleRow = fullDataset.trim().split("\n").slice(0, 1).join("\n") + "\n"

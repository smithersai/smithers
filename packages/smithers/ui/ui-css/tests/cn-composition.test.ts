import { describe, expect, test } from "bun:test";
import { cn, type ClassValue } from "../src/cn.ts";

// Each leaf has a literal expected contribution. The model never traverses
// arrays or reads flags. Only the separators between contributions are added.
const leaves: [ClassValue, string][] = [
  ["sui-button", "sui-button"],
  ["0", "0"],
  ["\t two words ", "\t two words "],
  ["", ""],
  [-2.5, "-2.5"],
  [0, ""],
  [NaN, ""],
  [1n, ""],
  [true, ""],
  [false, ""],
  [null, ""],
  [undefined, ""],
  [[], ""],
  [{ "": true }, ""],
  [{ active: 1, "": true }, "active "],
  [{ "": true, ready: [], hidden: 0, "in-progress": "false" }, "ready in-progress"],
];

describe("cn composition", () => {
  test("all ordered leaf triples preserve exact contributions across array groupings", () => {
    for (const [a, x] of leaves) {
      for (const [b, y] of leaves) {
        for (const [c, z] of leaves) {
          const expected = [x, y, z].filter((text) => text !== "").join(" ");
          expect(cn(a, b, c)).toBe(expected);
          expect(cn([a, b, c])).toBe(expected);
          expect(cn([a, b], c)).toBe(expected);
          expect(cn(a, [b, c])).toBe(expected);
          expect(cn([[a], [b, [c]]])).toBe(expected);
        }
      }
    }
  });

  test("own flags shadow inherited ones even when falsy or non-enumerable", () => {
    const inherited = { selected: true, busy: true, "3": true, inherited: true };
    const flags = Object.assign(Object.create(inherited) as Record<string, unknown>, {
      active: 1n,
      "10": [],
      "2": {},
      selected: 0,
    });
    Object.defineProperty(flags, "busy", { value: true, enumerable: false });

    // Integer keys precede names within each level, not across levels.
    expect(cn("sui", [flags], 1n)).toBe("sui 2 10 active 3 inherited");
  });

  test("a flag getter can change unvisited array slots before they are composed", () => {
    const names: ClassValue[] = [
      {
        get active() {
          names[1] = ["new", { selected: true }];
          delete names[2];
          return true;
        },
      },
      "old",
      "removed",
    ];
    expect(cn("before", names, "after")).toBe("before active new selected after");
  });
});

import { describe, expect, test } from "bun:test";
import {
  formatStatus,
  hasStatusTone,
  isTerminalRunStatus,
  normalizeStatus,
  statusClass,
  statusColor,
  statusColors,
  type StatusClass,
} from "../src/status.ts";
import { tokens } from "../src/tokens.ts";

const colors = {
  ok: tokens.success,
  warn: tokens.warning,
  bad: tokens.destructive,
  muted: tokens.mutedForeground,
  run: tokens.primary,
};

// Words, tone and display label for whole outcomes. In a longer host-defined
// name these words lose their special meaning (e.g. "Failure" vs "Failed").
const outcomes: [string, StatusClass, string][] = [
  ["Ok", "ok", "Complete"],
  ["Success", "ok", "Complete"],
  ["Done", "ok", "Done"],
  ["Finished", "ok", "Finished"],
  ["Continued", "ok", "Continued"],
  ["Succeeded", "ok", "Complete"],
  ["Succeeded With Failures", "warn", "Completed with failures"],
  ["Complete", "ok", "Complete"],
  ["Completed", "ok", "Complete"],
  ["Closed", "ok", "Closed"],
  ["Fixed", "ok", "Fixed"],
  ["Failed", "bad", "Failed"],
  ["Stalled", "bad", "Stalled"],
  ["Failure", "bad", "Failed"],
  ["Error", "bad", "Error"],
  ["Cancelled", "muted", "Cancelled"],
  ["Canceled", "muted", "Cancelled"],
  ["Skipped", "muted", "Skipped"],
];

function canonicalName(words: string) {
  return words.toLowerCase().replaceAll(" ", "-");
}

// Choose case per word and separator per gap. For n words the two padding
// choices bring the domain to 2^n * 2^(n-1) * 2 = 4^n spellings.
function checkSpellings(words: string, tone: StatusClass | undefined, label: string, terminal: boolean) {
  const expected = {
    normalized: canonicalName(words),
    recognized: tone !== undefined,
    tone: tone ?? "muted",
    color: colors[tone ?? "muted"],
    label,
    terminal,
  };
  const parts = words.split(" ");
  const forms = parts
    .map((word) => [word.toLowerCase(), word.toUpperCase()])
    .reduce((prefixes, next) =>
      prefixes.flatMap((prefix) => next.flatMap((word) => [`${prefix}-${word}`, `${prefix}_${word}`])),
    );
  const inputs = new Set(forms.flatMap((form) => [form, `\t${form}\u00a0`]));
  expect(inputs.size, words).toBe(4 ** parts.length);
  for (const input of inputs) {
    expect({
      normalized: normalizeStatus(input),
      recognized: hasStatusTone(input),
      tone: statusClass(input),
      color: statusColor(input),
      label: formatStatus(input),
      terminal: isTerminalRunStatus(input),
    }, input).toEqual(expected);
  }
}

describe("only whole outcomes stop polling", () => {
  for (const [words, tone, label] of outcomes) {
    test(words, () => {
      checkSpellings(words, tone, label, true);
      checkSpellings(`Waiting ${words}`, "warn", `Waiting ${words}`, false);
      checkSpellings(`Awaiting ${words}`, undefined, `Awaiting ${words}`, false);
      checkSpellings(`${words} Waiting`, undefined, `${words} Waiting`, false);
    });
  }
});

test("waiting needs a word boundary, and explicit live statuses keep their own labels", () => {
  checkSpellings("Waitingroom", undefined, "Waitingroom", false);
  checkSpellings("Waiting Human", "warn", "Waiting Human", false);
  checkSpellings("Awaiting Human", "warn", "Needs attention", false);
  checkSpellings("Wedged Node", "bad", "Node stalled", false);
  checkSpellings("Runaway Loop", "bad", "Runaway loop", false);
  checkSpellings("In Progress", "run", "In Progress", false);
  checkSpellings("Ready", "ok", "Ready", false);
  checkSpellings("Unknown", "muted", "Unknown", false);
});

test("outcomes are color aliases, but palette names alone do not register statuses", () => {
  for (const [words, tone] of outcomes) {
    expect(statusColors[canonicalName(words)], words).toBe(colors[tone]);
  }
  for (const name of ["run", "warn", "bad", "muted"] as const) {
    expect(statusColors[name]).toBe(colors[name]);
    expect(hasStatusTone(name)).toBe(false);
    expect(statusColor(name)).toBe(tokens.mutedForeground);
  }
});

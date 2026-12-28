/** What leaves memory for a file: credentials replaced, everything else byte for byte. */
import * as Redaction from "@smthrs/journal/Redaction"

export const text = (value: string): string => String(Redaction.redact(value))

/** `value` as JSON with string values and property names redacted. */
export const strings = (value: unknown): string =>
  JSON.stringify(value, (_, each: unknown) => {
    if (typeof each === "string") return text(each)
    if (each === null || typeof each !== "object" || Array.isArray(each)) return each
    return Object.fromEntries(Object.entries(each).map(([key, item]) => [text(key), item]))
  })

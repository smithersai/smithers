import { Fuzz } from "@smthrs/fuzz"
import { Arbitrary, Effect, Schema } from "effect"
import { describe, expect, it } from "vitest"
import {
  ERROR_REFERENCE_URL,
  getSmithersErrorDefinition,
  hasSmithersErrorShape,
  isSmithersError,
  isSmithersErrorCode,
  readSmithersErrorCode,
  SmithersError,
  smithersErrorCodes,
  smithersErrorDefinitions
} from "../src/index.ts"

const executions = Number(process.env.EFFECT_FUZZ_EXECUTIONS ?? (process.env.EFFECT_FUZZ ? "1000" : "250"))
const seed = Number(process.env.EFFECT_FUZZ_SEED ?? "20261122")

describe("@smthrs/errors comprehensive fuzz invariants", () => {
  it("constructs every SmithersErrorCode with/without details, cause, includeDocsUrl, and trailing docs suffix deduplication", async () => {
    const arb = Arbitrary.schema(
      Schema.Struct({
        codeIdx: Schema.Int.pipe(
          Schema.check(Schema.isBetween({ minimum: 0, maximum: smithersErrorCodes.length - 1 }))
        ),
        summary: Schema.Union([
          Schema.String.pipe(Schema.check(Schema.isMaxLength(48))),
          Schema.Literals([
            "",
            "   ",
            `boom See ${ERROR_REFERENCE_URL}`,
            `boom See ${ERROR_REFERENCE_URL}  See ${ERROR_REFERENCE_URL}  `
          ])
        ]),
        withDetails: Schema.Boolean,
        withCause: Schema.Boolean,
        includeDocsUrl: Schema.Boolean,
        detailVal: Schema.String.pipe(Schema.check(Schema.isMaxLength(24)))
      })
    )
    const report = await Effect.runPromise(
      Fuzz.run(
        arb,
        ({ codeIdx, summary, withDetails, withCause, includeDocsUrl, detailVal }) =>
          Effect.sync(() => {
            const code = smithersErrorCodes[codeIdx]!
            if (!isSmithersErrorCode(code)) return false
            if (
              smithersErrorDefinitions[code] === undefined || getSmithersErrorDefinition(code) === undefined
            ) return false

            const detailsInput = withDetails ? { k: detailVal } : undefined
            const causeVal = withCause ? new Error("root") : undefined
            const err = new SmithersError(code, summary, detailsInput, {
              includeDocsUrl,
              cause: causeVal
            })

            if (!isSmithersError(err) || !hasSmithersErrorShape(err)) return false
            if (err.code !== code || err.docsUrl !== ERROR_REFERENCE_URL) return false
            if (withDetails) {
              if (!Object.isFrozen(err.details) || err.details?.["k"] !== detailVal) return false
              detailsInput!["k"] = "mutated"
              if (err.details?.["k"] !== detailVal) return false
            } else if ("details" in err) {
              return false
            }
            if (withCause && err.cause !== causeVal) return false
            if (!withCause && Object.hasOwn(err, "cause")) return false

            const json = err.toJSON()
            if (json["code"] !== code) return false
            // Idempotent re-wrapping of err.message must never double-append docsUrl
            const rewrapped = new SmithersError(code, err.message)
            if (rewrapped.summary !== err.summary) return false
            return true
          }),
        { seed, executions }
      )
    )
    const failure = Fuzz.formatReport(report)
    if (failure !== undefined) throw new Error(failure)
    expect(report._tag).toBe("Passed")
  })

  it("isSmithersError, isSmithersErrorCode, and hasSmithersErrorShape reject every value that is not an Error", async () => {
    const arb = Arbitrary.schema(
      Schema.Union([
        Schema.Null,
        Schema.Boolean,
        Schema.Number,
        Schema.String.pipe(Schema.check(Schema.isMaxLength(40))),
        Schema.Array(Schema.String.pipe(Schema.check(Schema.isMaxLength(8)))).pipe(Schema.check(Schema.isMaxLength(3))),
        Schema.Struct({
          _tag: Schema.Literals(["SmithersError", "Other"]),
          code: Schema.String,
          message: Schema.String
        })
      ])
    )
    const report = await Effect.runPromise(
      Fuzz.run(
        arb,
        (value) =>
          Effect.sync(() => {
            const isCode = typeof value === "string" && (smithersErrorCodes as ReadonlyArray<string>).includes(value)
            return isSmithersErrorCode(value) === isCode && !isSmithersError(value) && !hasSmithersErrorShape(value)
          }),
        { seed: seed + 1, executions }
      )
    )
    const failure = Fuzz.formatReport(report)
    if (failure !== undefined) throw new Error(failure)
    expect(report._tag).toBe("Passed")
  })

  it("hasSmithersErrorShape accepts an Error exactly when all four fields are valid", async () => {
    // Each field says whether it is valid, so the expected answer comes from
    // the generator and not from a second copy of the check.
    const field = <V extends Schema.Top, I extends Schema.Top>(valid: V, invalid: I) =>
      Schema.Union([
        Schema.Struct({ valid: Schema.Literal(true), value: valid }),
        Schema.Struct({ valid: Schema.Literal(false), value: invalid })
      ])
    const text = Schema.String.pipe(Schema.check(Schema.isMaxLength(16)))
    const notText = Schema.Union([Schema.Null, Schema.Undefined, Schema.Number, Schema.Boolean])
    const arb = Arbitrary.schema(
      Schema.Struct({
        code: field(
          Schema.Literals(smithersErrorCodes),
          Schema.Union([Schema.Literals(["", "NOPE", "toString", "__proto__", "invalid_input"]), notText])
        ),
        summary: field(text, notText),
        docsUrl: field(text, notText),
        details: field(
          Schema.Union([Schema.Undefined, Schema.Struct({ reason: text })]),
          Schema.Union([Schema.Null, text, Schema.Number, Schema.Array(text)])
        )
      })
    )
    const answers = { accepted: 0, rejected: 0 }
    const report = await Effect.runPromise(
      Fuzz.run(
        arb,
        ({ code, summary, docsUrl, details }) =>
          Effect.sync(() => {
            const fields = {
              code: code.value,
              summary: summary.value,
              docsUrl: docsUrl.value,
              details: details.value
            }
            const valid = code.valid && summary.valid && docsUrl.valid && details.valid
            answers[valid ? "accepted" : "rejected"]++
            const error = Object.assign(new Error("generated"), fields)
            return hasSmithersErrorShape(error) === valid &&
              readSmithersErrorCode(error) === (valid ? code.value : undefined) &&
              !isSmithersError(error) &&
              !hasSmithersErrorShape(fields)
          }),
        { seed: seed + 2, executions }
      )
    )
    const failure = Fuzz.formatReport(report)
    if (failure !== undefined) throw new Error(failure)
    expect(report._tag).toBe("Passed")
    expect(answers.accepted).toBeGreaterThan(0)
    expect(answers.rejected).toBeGreaterThan(0)
  })
})

import { Logger } from "effect"
import { Logger as StructuredLogger } from "@smthrs/observability"

/** One log record as Workers Logs indexes it: its message, level and annotations, without its trace ids. */
export interface LogLine {
  readonly message: unknown
  readonly level: string
  readonly [field: string]: unknown
}

/** A logger that keeps each record in `lines` and prints nothing. */
export const captureLogs = () => {
  const lines: Array<LogLine> = []
  const logger = Logger.make((options) => {
    const { annotations: { trace_id: _, span_id: __, ...fields }, level, message } =
      StructuredLogger.formatStructured.log(options)
    lines.push({ message: Array.isArray(message) ? message[0] : message, level, ...fields })
  })
  return { lines, layer: Logger.layer([logger], { mergeWithExisting: false }) }
}

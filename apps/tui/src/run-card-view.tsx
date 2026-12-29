import * as SubagentCard from "@smthrs/rpc/SubagentCard"
import stringWidth from "string-width"
import type * as RunCard from "./run-card.ts"
import { summary } from "./run-card.ts"
import { color } from "./theme.ts"
import { TranscriptRail } from "./transcript-rail.tsx"
import { bar } from "./view.tsx"

/** One host card, updated in place from its run's actual state and receipts. */
export function RunCardView(props: {
  readonly id: string
  readonly card: RunCard.Card
  readonly width: number
  readonly focused: boolean
  readonly lane: string
  readonly onOpen: () => void
  readonly onDiff?: () => void
  readonly onUndo?: () => void
}) {
  const { card } = props
  const room = Math.max(1, props.width - 3)
  const aside = card.outcome === "requested" || card.outcome === "queued" ?
    card.outcome
    : card.outcome === "done" || card.outcome === "working" || card.failure !== undefined
    ? card.duration
    : `${card.outcome} · ${card.duration}`
  const fullMetadata = ` · ${aside}${card.undone ? " · undone" : ""}`
  const clockMetadata = card.outcome === "requested" || card.outcome === "queued" ? "" : ` · ${card.duration}`
  const metadata = stringWidth(fullMetadata) < room ?
    fullMetadata :
    stringWidth(clockMetadata) < room
    ? clockMetadata
    : ""
  const flowFailure = card.failure === undefined ? undefined : `failed: ${card.failure}`
  const outcome = flowFailure !== undefined ?
    ` · ${flowFailure}` :
    card.result !== undefined
    ? ` → ${card.result}`
    : ""
  // Keep a recognizable title and clock. Move a failure that would be cut off
  // to the rail, whether it came from a flow's result or a worker's status.
  const tailRoom = room - stringWidth(metadata) - Math.min(16, stringWidth(card.title))
  const failure = flowFailure !== undefined && stringWidth(outcome) > tailRoom ?
    stringWidth(flowFailure) <= room ? flowFailure : card.failure
    : metadata !== fullMetadata && card.outcome.startsWith("failed: ")
    ? card.outcome
    : undefined
  const tail = failure === undefined ? SubagentCard.clip(outcome, Math.max(1, tailRoom)) : ""
  const title = SubagentCard.clip(card.title, Math.max(1, room - stringWidth(metadata) - stringWidth(tail)))
  const failureLines = failure === undefined ? [] : summary(failure, room)
  // The rail takes two cells. The full action row needs 26 more, Open alone needs 10.
  const columnGap = props.width < 28 ? 1 : 2
  const openLabel = props.width < 12 ? "⏎ Open" : "enter Open"
  return (
    <box id={props.id} style={{ marginBottom: 1, flexShrink: 0 }}>
      <box {...(props.focused ? { backgroundColor: color.selected } : {})}>
        <text wrapMode="none" onMouseDown={props.onOpen}>
          <span fg={card.tone}>{card.glyph}{" "}</span>
          <strong fg={color.text}>{title}</strong>
          <span fg={color.faint}>{metadata}</span>
          {tail === "" ? null : <span fg={color.text}>{tail}</span>}
        </text>
      </box>
      {failure === undefined && card.modelSwitch === undefined && card.steps.length === 0 &&
          card.answer === undefined &&
          card.receipts.length === 0 &&
          (card.result !== undefined || !card.settled)
        ? null :
        (
          <TranscriptRail
            style={{ border: ["left"], paddingLeft: 1 }}
            customBorderChars={{ ...bar, vertical: "▌" }}
            borderColor={props.lane}
            {...(props.focused ? { backgroundColor: color.selected } : {})}
          >
            {failureLines.map((line, index) => (
              <text key={`failure:${index}`} fg={card.tone} wrapMode="none">{line}</text>
            ))}
            {card.modelSwitch === undefined ? null : <text fg={color.faint} wrapMode="word">{card.modelSwitch}</text>}
            {card.steps.map((line, index) => (
              <text key={index} fg={color.text} wrapMode="none">{SubagentCard.clip(line, room)}</text>
            ))}
            {summary(card.answer ?? "", room).map((line, index) => (
              <text key={`answer:${index}`} fg={color.text} wrapMode="none">{line}</text>
            ))}
            {card.receipts.length === 0
              ? null
              : <text fg={color.muted} wrapMode="word">{card.receipts.join(" · ")}</text>}
            {card.evidence === undefined ? null : <text fg={color.muted} wrapMode="word">{card.evidence}</text>}
            {!card.settled ? null : (
              <box style={{ flexDirection: "row", flexWrap: "wrap", columnGap }}>
                {card.diff ? <text fg={color.muted} onMouseDown={props.onDiff}>d Diff</text> : null}
                {card.undo ? <text fg={color.muted} onMouseDown={props.onUndo}>u Undo</text> : null}
                <text
                  fg={color.muted}
                  onMouseDown={props.onOpen}
                  {...(props.focused ? { backgroundColor: color.selected } : {})}
                >
                  {openLabel}
                </text>
              </box>
            )}
          </TranscriptRail>
        )}
    </box>
  )
}

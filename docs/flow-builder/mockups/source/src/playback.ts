import { MORNING_TRIAGE } from "./flow.ts"
import { FRAMES } from "./script.ts"

export interface Playback {
  readonly flowId: string
  readonly index: number
  readonly playing: boolean
  /** Undefined follows the script. Null keeps the drawer dismissed. */
  readonly pick?: string | null
}

const last = FRAMES.length - 1

export const demoAt = (index: number, playing = true): Playback => ({
  flowId: MORNING_TRIAGE.id,
  index: Math.max(0, Math.min(last, index)),
  playing: playing && index < last
})

export const togglePlayback = (current: Playback): Playback => {
  if (current.index === last) return demoAt(0)
  // A library flow is a snapshot. Resume the demo where the picker paused it.
  if (current.flowId !== MORNING_TRIAGE.id) return demoAt(current.index)
  return { ...current, playing: !current.playing }
}

export const advancePlayback = (current: Playback): Playback => {
  if (!current.playing || current.flowId !== MORNING_TRIAGE.id) return current
  // Automatic steps preserve a manual selection or dismissal, unlike seeking.
  return { ...current, ...demoAt(current.index + 1) }
}

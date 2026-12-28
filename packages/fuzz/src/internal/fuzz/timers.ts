/** @internal */
export interface Timer {
  readonly deadline: bigint
  readonly sequence: number
  readonly wake: () => void
  /** The timer's slot in the heap, kept by {@link Timers}. */
  index?: number
}

const before = (left: Timer, right: Timer): boolean =>
  left.deadline < right.deadline || (left.deadline === right.deadline && left.sequence < right.sequence)

/**
 * The sleepers of one world in a binary heap: earliest deadline first, then registration order. Each timer knows its
 * slot, so interrupting many sleepers does not scan the others.
 *
 * @internal
 */
export class Timers {
  readonly heap: Array<Timer> = []

  peek(): Timer | undefined {
    return this.heap[0]
  }

  push(timer: Timer): void {
    this.heap.push(timer)
    this.place(timer, this.heap.length - 1)
  }

  /** Withdraws a timer. One that already left does nothing. */
  remove(timer: Timer): void {
    const at = timer.index
    if (at === undefined || this.heap[at] !== timer) return
    const last = this.heap.pop()!
    if (last !== timer) this.place(last, at)
  }

  /** Moves a timer from a free slot to the one where the heap order holds. */
  private place(timer: Timer, slot: number): void {
    const heap = this.heap
    let at = slot
    const shift = (from: number) => {
      const other = heap[from]!
      heap[at] = other
      other.index = at
      at = from
    }
    for (let parent = (at - 1) >> 1; at > 0 && before(timer, heap[parent]!); parent = (at - 1) >> 1) shift(parent)
    while (true) {
      let child = 2 * at + 1
      if (child + 1 < heap.length && before(heap[child + 1]!, heap[child]!)) child++
      if (child >= heap.length || !before(heap[child]!, timer)) break
      shift(child)
    }
    heap[at] = timer
    timer.index = at
  }
}

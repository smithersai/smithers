/**
 * `/save-flow`: drafts a Markdown flow from what a person asked in this chat,
 * through the same core as `smthrs flow draft`.
 *
 * A checklist picks the steps, a form names the flow, the text that changes
 * and the model, and a full-height view shows the exact files. Nothing is written
 * until the person presses the save key on those files, and the write is bound
 * to their digest. The saved view then tests, runs or removes that flow.
 * `app.tsx` draws the steps and routes the keys; no shell runs here.
 */
import * as BunControl from "@smthrs/cli/BunControl"
import * as Promote from "@smthrs/cli/commands/ConversationPromote"
import * as NodeControl from "@smthrs/cli/NodeControl"
import type * as Registry from "@smthrs/registry/Registry"
import * as Form from "@smthrs/ui/flow-form"
import { Effect, Schema } from "effect"
import { useRef, useState } from "react"
import * as Approvals from "./approvals.ts"
import { tuiRuntime } from "./effect-boundary.ts"
import * as Failures from "./failures.ts"
import type { FlowForm } from "./key-dispatch.ts"

const NativeControl = process.versions.bun === undefined ? NodeControl : BunControl

/** The dialog that picks which steps the flow keeps. */
export interface Checklist {
  readonly kind: "save-flow"
  readonly query: ""
  readonly selected: number
  readonly conversation: Promote.Conversation
  /** Numbers of the conversation's instructions. */
  readonly checked: ReadonlySet<number>
}

/** Why a step cannot be checked. Its text may be private, so the row never shows it. */
const withheld: Readonly<Record<Promote.Exclusion, string>> = {
  not_typed: "you did not type it",
  not_finished: "did not finish",
  not_checked: "its answer was not checked",
  redacted: "held a credential",
  private: "holds private text",
  has_input: "already says [args]"
}

/** Every step in conversation order, the ones that cannot be checked included. */
const steps = (conversation: Promote.Conversation) =>
  [...conversation.instructions, ...conversation.excluded].sort((a, b) => a.number - b.number)

export const rows = (open: Checklist) =>
  steps(open.conversation).map((step) => ({
    key: String(step.number),
    label: "reason" in step
      ? `    Step ${step.number}: ${withheld[step.reason]}`
      : `${open.checked.has(step.number) ? "[x]" : "[ ]"} ${step.unverified === true ? "May not be yours: " : ""}${
        step.text.replace(/\s+/g, " ")
      }`,
    value: String(step.number)
  }))

/** Checks or unchecks the selected step. */
export const toggle = (open: Checklist): Checklist => {
  const step = steps(open.conversation)[open.selected]
  if (step === undefined || "reason" in step) return open
  const checked = new Set(open.checked)
  if (!checked.delete(step.number)) checked.add(step.number)
  return { ...open, checked }
}

/**
 * The newest step the person typed is checked: the last request is the likeliest
 * one. A step that may not be theirs waits for them to check it.
 */
export const checklist = (conversation: Promote.Conversation): Checklist | undefined => {
  const typed = conversation.instructions.findLast(({ unverified }) => unverified !== true)
  const shown = typed ?? conversation.instructions.at(-1)
  return shown === undefined ? undefined : {
    kind: "save-flow",
    query: "",
    selected: steps(conversation).findIndex(({ number }) => number === shown.number),
    conversation,
    checked: new Set(typed === undefined ? [] : [typed.number])
  }
}

/** A first guess at the text that changes: something quoted, else a path or file, else an issue number. */
export const suggest = (texts: ReadonlyArray<string>): string => {
  const shapes = [
    /[`"]([^`"\n]{2,80})[`"]/,
    /(?:^|\s)((?:[\w.-]+\/)+[\w.-]*\w|[\w-]+\.[a-z]{1,5})(?=$|[\s,;:.!?)])/,
    /(?:^|\s)(#\d+)\b/
  ]
  for (const shape of shapes) {
    for (const text of texts) {
      const found = shape.exec(text)?.[1]
      if (found !== undefined) return found
    }
  }
  return ""
}

const draftForm = "save-flow:draft"
const runForm = "save-flow:run"
/** Whether a form is one of this module's, not a flow run's or a worker's. */
export const isForm = (id: string): boolean => id === draftForm || id === runForm

const Draft = Schema.Struct({
  name: Schema.String,
  vary: Schema.String,
  example: Schema.String,
  access: Schema.Literals(["read", "edit", "run"]),
  /** A `provider:model`, or {@link everyRun}. Absent when this chat's model cannot be named. */
  model: Schema.optionalKey(Schema.String),
  vary2: Schema.optionalKey(Schema.String),
  example2: Schema.optionalKey(Schema.String),
  vary3: Schema.optionalKey(Schema.String),
  example3: Schema.optionalKey(Schema.String)
})
/** Other text that changes, with its example. Both may stay blank; text in either makes every input named. */
const others = [["vary2", "example2"], ["vary3", "example3"]] as const
/** The Model choice that names none, so each run picks one. */
const everyRun = "each-run"
const accessLabels: Readonly<Record<Promote.Access, string>> = {
  read: "Read",
  edit: "Read, edit",
  run: "Read, edit, run commands"
}
const draftFields = Form.formFieldsFor(Draft, {
  fields: {
    name: { label: "Name" },
    vary: { label: "Text to change" },
    example: { label: "Changed to" },
    access: { label: "Access" },
    model: { label: "Model" },
    vary2: { label: "Also change" },
    example2: { label: "Changed to" },
    vary3: { label: "Also change" },
    example3: { label: "Changed to" }
  }
}).map((field) =>
  field.name === "access"
    ? { ...field, options: Object.entries(accessLabels).map(([value, label]) => ({ value, label })) }
    : field
)
/** The draft's fields. The model is a choice only when the file can name this chat's. */
const fieldsFor = (model: string | undefined): FlowForm["fields"] =>
  draftFields.flatMap((field): FlowForm["fields"] =>
    field.name !== "model" ? [field] : model === undefined ? [] : [{
      ...field,
      kind: "select",
      options: [{ value: model, label: model }, { value: everyRun, label: "Each run chooses" }]
    }]
  )
const Run = Schema.Struct({ args: Schema.String })
/** What a saved flow's run asks for: one new text, or each named input, which holds its default until it is changed. */
export const runFormOf = (inputs: Promote.Proposal["inputs"]): Pick<FlowForm, "fields" | "draft"> & {
  readonly schema: Schema.Top
} => {
  if (inputs === undefined) {
    return { schema: Run, fields: Form.formFieldsFor(Run, { fields: { args: { label: "New input" } } }), draft: {} }
  }
  const schema = Schema.Struct(
    Object.fromEntries(inputs.map(({ name }) => [name, Schema.optionalKey(Schema.String)]))
  )
  return {
    schema,
    fields: Form.formFieldsFor(schema, {
      fields: Object.fromEntries(inputs.map(({ name }) => [name, { label: name }]))
    }),
    draft: Object.fromEntries(inputs.map(({ default: usual, name }) => [name, usual]))
  }
}

export interface Note {
  readonly text: string
  readonly failed?: true
}

/** What the full-height view shows. */
export type Step =
  | { readonly at: "drafting" }
  | {
    readonly at: "draft"
    readonly proposal: Promote.Proposal
    /** Until then the save key waits: a key typed ahead is not consent. */
    readonly armedAt: number
    readonly writing?: true
    readonly note?: Note
  }
  | {
    readonly at: "saved"
    readonly proposal: Promote.Proposal
    /** A test or an undo runs. */
    readonly busy?: true
    readonly note?: Note
  }

const because = (error: unknown): string =>
  (error as { readonly _tag?: unknown } | undefined)?._tag === "/cli/UsageError"
    ? "Use letters, digits, - and _ in the name."
    : Failures.line("save", error)

/** The field a refusal is about, so the person types there next. */
const fieldOf = (error: unknown, values: typeof Draft.Type): string => {
  const { code, message } = (error ?? {}) as { readonly code?: unknown; readonly message?: unknown }
  const other = others.find(([vary, example]) => {
    const text = values[vary]?.trim() ?? ""
    // An example without its text, or the text the refusal quotes.
    return text === "" ? Boolean(values[example]?.trim()) : String(message).includes(JSON.stringify(text))
  })
  return code === "vary_required" || code === "vary_not_found" || code === "input_not_separated"
    ? other?.[0] ?? "vary"
    : code === "model_not_portable"
    ? "model"
    : "name"
}

export const useSaveFlow = (options: {
  readonly cwd: string
  /** The file of the conversation on screen. */
  readonly file: () => string
  /** This chat's model as a flow file may name it (`Models.portableSeat`). */
  readonly model: () => string | undefined
  readonly openChecklist: (open: Checklist) => void
  readonly changeForm: (form: FlowForm | undefined) => void
  readonly setStatus: (text: string, tone?: "info" | "warning" | "danger") => void
  /** This session wrote or removed a flow's files. */
  readonly changed: (flow: string) => void
  /** Plans the flow afresh, asks for its permissions and runs it durably. */
  readonly run: (flow: string, input: Record<string, unknown>) => void
}) => {
  const latest = useRef(options)
  latest.current = options
  const [step, setStep] = useState<Step | undefined>()
  // Keys read the step through this, so none acts on a stale render.
  const live = useRef<Step | undefined>(undefined)
  /** Bumped by every close, so work that settles later cannot reopen the view. */
  const generation = useRef(0)
  const work = useRef<
    | {
      readonly conversation: Promote.Conversation
      readonly instructions: ReadonlyArray<number>
      /** Read once, so switching the chat's model later does not change the draft. */
      readonly model: string | undefined
      readonly values: FlowForm["draft"]
    }
    | undefined
  >(undefined)

  const show = (next: Step | undefined) => {
    live.current = next
    setStep(next)
  }
  const close = () => {
    generation.current++
    show(undefined)
  }
  /** Runs `effect` for this project; `then` hears whether its view is still the one shown. */
  const start = <A, E>(
    effect: Effect.Effect<A, E, Registry.Registry>,
    then: (current: boolean, value: A) => void,
    failed: (current: boolean, error: unknown) => void
  ) => {
    const mine = generation.current
    void tuiRuntime.runPromise(effect.pipe(Effect.provide(NativeControl.layerRegistry(latest.current.cwd)))).then(
      (value) => then(generation.current === mine, value),
      (error: unknown) => failed(generation.current === mine, error)
    )
  }
  const openForm = (values: FlowForm["draft"], problem?: { readonly error: string; readonly field: string }) => {
    const fields = fieldsFor(work.current?.model)
    latest.current.changeForm({
      id: draftForm,
      flow: "Save as flow",
      fields,
      draft: values,
      focus: problem === undefined ? 0 : fields.findIndex(({ name }) => name === problem.field),
      ...(problem === undefined ? {} : { error: problem.error })
    })
  }

  /** `/save-flow`: reads this conversation's steps and opens the checklist. */
  const open = () => {
    close()
    const { cwd, file } = latest.current
    start(Promote.load(file(), cwd), (current, conversation) => {
      if (!current) return
      const next = checklist(conversation)
      if (next === undefined) {
        const last = conversation.excluded.at(-1)
        const why = last === undefined ? "" : `. Step ${last.number}: ${withheld[last.reason]}`
        return latest.current.setStatus(`Nothing to save yet${why}`, "warning")
      }
      latest.current.openChecklist(next)
    }, (current, error) => {
      if (current) latest.current.setStatus(because(error), "warning")
    })
  }

  /** The checklist's Enter: opens the form for the checked steps. */
  const choose = (chosen: Checklist) => {
    const instructions = chosen.conversation.instructions.filter(({ number }) => chosen.checked.has(number))
    const model = latest.current.model()
    const vary = suggest(instructions.map(({ text }) => text))
    const values: FlowForm["draft"] = model === undefined ? { vary } : { vary, model }
    work.current = {
      conversation: chosen.conversation,
      instructions: instructions.map(({ number }) => number),
      model,
      values
    }
    openForm(values)
  }

  const draft = (values: typeof Draft.Type) => {
    if (work.current === undefined) return
    work.current = { ...work.current, values }
    const { conversation, instructions } = work.current
    const { access, example, model, name, vary } = values
    const request: Promote.Request = {
      name,
      vary,
      example,
      access,
      also: others.flatMap(([text, changed]) => {
        const pair = { vary: values[text]?.trim() ?? "", example: values[changed]?.trim() || undefined }
        return pair.vary === "" && pair.example === undefined ? [] : [pair]
      }),
      instructions,
      ...(model === undefined || model === everyRun ? {} : { model })
    }
    generation.current++
    show({ at: "drafting" })
    start(Promote.propose(conversation, request, latest.current.cwd), (current, proposal) => {
      if (current) show({ at: "draft", proposal, armedAt: Date.now() + Approvals.armMs })
    }, (current, error) => {
      if (!current) return
      close()
      openForm(values, { error: because(error), field: fieldOf(error, values) })
    })
  }

  return {
    step,
    /** The step now, for a key handled before the next render. */
    current: () => live.current,
    /** Whether the form offered this chat's model. */
    nameable: () => work.current?.model !== undefined,
    open,
    choose,
    close,
    schema: (id: string): Schema.Top => {
      if (id === draftForm) return Draft
      return runFormOf(live.current?.at === "saved" ? live.current.proposal.inputs : undefined).schema
    },
    /** A submitted form: drafts the flow, or runs the saved one. */
    fill: (id: string, payload: Record<string, unknown>) => {
      if (id === draftForm) return draft(payload as typeof Draft.Type)
      const saved = live.current
      if (saved?.at !== "saved") return
      close()
      // The payload holds exactly what the run form asked for.
      latest.current.run(saved.proposal.flow, payload)
    },
    /** Esc: from a draft back to its form, from a saved flow back to the chat. A write under way finishes first. */
    back: () => {
      const from = live.current
      if (from?.at === "draft" && from.writing === true) return
      close()
      if (from?.at !== "saved" && work.current !== undefined) openForm(work.current.values)
    },
    /** Writes the draft on screen, exactly. */
    save: () => {
      const from = live.current
      if (from?.at !== "draft" || from.writing === true || Date.now() < from.armedAt) return
      const { armedAt, proposal } = from
      show({ at: "draft", proposal, armedAt, writing: true })
      start(Promote.accept(proposal, proposal.digest, latest.current.cwd), (current) => {
        latest.current.changed(proposal.flow)
        if (current) show({ at: "saved", proposal })
        else latest.current.setStatus(`Saved ${proposal.flow}`)
      }, (current, error) => {
        const text = because(error)
        if (current) show({ at: "draft", proposal, armedAt, note: { text, failed: true } })
        else latest.current.setStatus(text, "warning")
      })
    },
    /** Checks the saved flow against its fixture. No model runs. */
    test: () => {
      const from = live.current
      if (from?.at !== "saved" || from.busy === true) return
      const { proposal } = from
      show({ at: "saved", proposal, busy: true })
      start(Promote.test(proposal.flow), (current, report) => {
        if (!current) return
        show({
          at: "saved",
          proposal,
          note: { text: `✓ Prompt checks passed (${report.cases.length}). No model ran, so the task is untested.` }
        })
      }, (current, error) => {
        if (current) show({ at: "saved", proposal, note: { text: because(error), failed: true } })
      })
    },
    /** Asks for the saved flow's next input. */
    again: () => {
      const from = live.current
      if (from?.at !== "saved" || from.busy === true) return
      const { draft, fields } = runFormOf(from.proposal.inputs)
      latest.current.changeForm({ id: runForm, flow: `Run ${from.proposal.flow}`, fields, draft, focus: 0 })
    },
    /** Removes the files this save wrote, unless they changed since. */
    undo: () => {
      const from = live.current
      if (from?.at !== "saved" || from.busy === true) return
      const { proposal } = from
      show({ at: "saved", proposal, busy: true })
      start(Promote.undo(proposal, latest.current.cwd), (current) => {
        latest.current.changed(proposal.flow)
        if (current) close()
        latest.current.setStatus(`Removed ${proposal.flow}`)
      }, (current, error) => {
        const text = because(error)
        if (current) show({ at: "saved", proposal, note: { text, failed: true } })
        else latest.current.setStatus(text, "warning")
      })
    }
  }
}

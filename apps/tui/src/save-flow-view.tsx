/**
 * `/save-flow`'s full-height view: the task a changed input gives, what the
 * flow may do and every byte of its files, then the flow once it is written.
 */
import type { ScrollBoxRenderable } from "@opentui/core"
import { existsSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { type ReactNode, type RefObject, useMemo, useRef } from "react"
import type { Mode } from "./approval-mode.ts"
import type { Step } from "./save-flow.ts"
import { color } from "./theme.ts"

function Section(props: { readonly title: string; readonly warning?: boolean; readonly children: ReactNode }) {
  return (
    <box style={{ marginBottom: 1, flexShrink: 0 }}>
      <text fg={props.warning === true ? color.warning : color.brand} wrapMode="word">{props.title}</text>
      <text fg={color.text} wrapMode="word">{props.children}</text>
    </box>
  )
}

/** Which model runs the flow. A flow that names none may pick one this machine has no sign-in for. */
const modelText = (model: string | undefined, nameable: boolean): string =>
  model ??
    `${nameable ? "" : "This chat's model cannot be named in a flow. "}` +
      "Smithers picks a model for each run. You need access to that model."

/**
 * What this session's approval mode does with a run. The launch is what asks:
 * its approval covers the whole run, so nothing here promises a question per action.
 */
const approvalText = (mode: Mode | undefined, capabilities: ReadonlyArray<string>): string | undefined => {
  if (mode === undefined) return undefined
  if (capabilities.every((capability) => capability.startsWith("fs:read:"))) {
    return `Read-only runs start without asking in approval mode ${mode}.`
  }
  switch (mode) {
    case "ask":
      return "Approval mode ask requests this access once for the whole run."
    case "all":
      return "Approval mode all lets the flow act without asking."
    case "deny":
      return "Approval mode deny blocks this run."
  }
}

/** The example that gave the task on screen. */
const changedText = ({ example, inputs }: Extract<Step, { readonly at: "draft" }>["proposal"]): string =>
  inputs === undefined
    ? `the input is ${JSON.stringify(example)}`
    : inputs.map((input) => `${input.name} is ${JSON.stringify(input.example)}`).join(" and ")

/** Whether `cwd` or a folder above it is a jj workspace. Unlike `Context.vcs`, a nearer `.git` does not end the search. */
const insideJj = (cwd: string): boolean => {
  for (let directory = resolve(cwd);; directory = dirname(directory)) {
    if (existsSync(join(directory, ".jj"))) return true
    if (dirname(directory) === directory) return false
  }
}

export function SaveFlowView(props: {
  readonly step: Step
  /** The project folder a run works in. */
  readonly cwd: string
  /** This session's approval mode, when the host has one. */
  readonly approvals: Mode | undefined
  /** Whether the flow could have named this chat's model. */
  readonly nameable: boolean
  /** Lines, or a half page with `page`. */
  readonly scrollRef: RefObject<((by: number, page: boolean) => void) | undefined>
}) {
  const scroll = useRef<ScrollBoxRenderable>(null)
  props.scrollRef.current = (by, page) =>
    page ? scroll.current?.scrollBy(by * 0.5, "viewport") : scroll.current?.scrollBy(by)
  const { cwd, step } = props
  const edits = step.at !== "drafting" &&
    step.proposal.capabilities.some((capability) => capability.startsWith("fs:write:"))
  // The engine snapshots with jj before an edit. Read once per step, so a save looks again.
  const needsJj = useMemo(() => edits && !insideJj(cwd), [cwd, edits, step.at])
  if (step.at === "drafting") {
    return (
      <box style={{ flexGrow: 1, minHeight: 0, paddingLeft: 1 }}>
        <text fg={color.muted}>Checking the draft</text>
      </box>
    )
  }
  const { proposal } = step
  // `flow.mdx` is written last and read first.
  const files = [...proposal.files].reverse()
  return (
    <box style={{ flexGrow: 1, flexShrink: 1, minHeight: 0, paddingLeft: 1 }}>
      <text wrapMode="none" style={{ flexShrink: 0, marginBottom: 1 }}>
        {step.at === "saved" ? <span fg={color.success}>{"✓ "}</span> : null}
        <strong fg={color.text}>{proposal.flow}</strong>
        <span fg={color.faint}>
          {step.at === "saved"
            ? "  saved as a draft · never run"
            : step.writing === true
            ? "  saving"
            : "  not saved yet"}
        </span>
      </text>
      <scrollbox
        ref={scroll}
        style={{ flexGrow: 1, flexShrink: 1, minHeight: 0, scrollbarOptions: { visible: false } }}
      >
        <Section title="Access for each run">
          {[proposal.capabilities.join(", "), approvalText(props.approvals, proposal.capabilities)]
            .filter((line) => line !== undefined).join("\n")}
        </Section>
        {needsJj
          ? (
            <Section title="Edits need jj, and this folder has none" warning>
              A run stops at its first edit. To opt in, run jj git init --colocate at the root of this project or Git
              checkout.
            </Section>
          )
          : null}
        <Section title={proposal.model === undefined ? "Model, not named" : "Model, the same on every run"}>
          {modelText(proposal.model, props.nameable)}
        </Section>
        {proposal.inputs === undefined
          ? null
          : (
            <Section title="Inputs, and the text each has when left alone">
              {proposal.inputs.map((input) => `${input.name}: ${JSON.stringify(input.default)}`).join("\n")}
            </Section>
          )}
        {step.at === "saved"
          ? <Section title="Files">{files.map((file) => file.path).join("\n")}</Section>
          : (
            <>
              <Section title={`The task when ${changedText(proposal)}`}>
                {proposal.changed.trimEnd()}
              </Section>
              {files.map((file) => <Section key={file.path} title={file.path}>{file.contents.trimEnd()}</Section>)}
            </>
          )}
      </scrollbox>
      {step.note === undefined
        ? null
        : (
          <text
            fg={step.note.failed === true ? color.danger : color.success}
            wrapMode="word"
            style={{ flexShrink: 0, marginTop: 1 }}
          >
            {step.note.text}
          </text>
        )}
    </box>
  )
}

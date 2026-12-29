import * as Failures from "./failures.ts"
import * as Log from "./log.ts"
/**
 * smithers-tui [directory] [--model provider:id] [-c | -r] [-p "prompt"] [--approve ask|all|deny] [--budget-tokens n]
 *
 *   --plugin         workspace or supervised. Omit for a bare REPL.
 *   --approve        ask, deny or explicitly allow all workspace calls.
 *   --budget-tokens  stop a turn or worker at this many tokens (default 200M; 0 or none disables)
 *   --budget-daily-tokens  stop new model calls at this many tokens per UTC day (default 2B)
 *   -c, --continue   continue the latest session in this directory, also with -p
 *   -r, --resume     pick a session to continue
 *   -p, --print      run one prompt and print the answer
 *   --box            run worker tools in a Smithers Cloud workspace, owner/repo/id (or SMITHERS_BOX)
 */
import * as ScriptedJudge from "@smthrs/agent/ScriptedJudge"
import * as Seat from "@smthrs/agent/Seat"
import * as SeatResolver from "@smthrs/agent/SeatResolver"
import { spawnSync } from "node:child_process"
import { existsSync } from "node:fs"
import { resolve } from "node:path"
import * as Approvals from "./approvals.ts"
import * as Box from "./box.ts"
import type * as Cli from "./cli.ts"
import * as Debug from "./debug.ts"
import { tuiRuntime } from "./effect-boundary.ts"
import type * as FlowControls from "./flow-control.ts"
import * as Host from "./host.ts"
import * as Models from "./models.ts"
import * as Print from "./print.ts"
import * as Session from "./session.ts"
import * as Setup from "./setup.ts"
import * as Spend from "./spend.ts"

/**
 * Start the agent only after the entry point has accepted a workspace and
 * options. `connecting` is the session a person left with `/connect`: the
 * setup menu asks again, and that session continues once it is answered.
 */
export const run = async (
  parsed: Extract<ReturnType<typeof Cli.configure>, { cwd: string }>,
  connecting?: { readonly file: string; readonly draft: string | undefined }
): Promise<void> => {
  const { values, cwd, box, approvals, budget } = parsed
  // Resolved before the chdir below, so a relative recording names the caller's file.
  const replay = process.env.SMITHERS_TUI_REPLAY === undefined ? undefined : resolve(process.env.SMITHERS_TUI_REPLAY)
  try {
    process.chdir(cwd)
  } catch {
    console.error(`Cannot open directory: ${cwd}`)
    process.exit(1)
  }

  // Resolve --model first. A print replay needs neither provider logins nor an account pool lookup.
  const requestedSeat = values.model ?? (replay === undefined ? undefined : `replay:${replay}`)
  let available: Models.Available = values.print !== undefined && requestedSeat?.startsWith("replay:")
    ? { models: [], defaultSeat: requestedSeat, workerSeat: requestedSeat, environment: process.env }
    : await tuiRuntime.runPromise(Models.detect(process.env))
  // Someone at the terminal can connect a model here; an explicit --model is theirs to answer for.
  if (requestedSeat === undefined && values.print === undefined) {
    const connected = await Setup.connect(available, process.env, connecting?.draft !== undefined)
    if ("exit" in connected) process.exit(connected.exit)
    available = connected
  } else if (requestedSeat?.startsWith("replay:") !== true) {
    // Print mode and an explicit model skip the menu. A sole provider key cannot judge, so nothing is
    // routed; only that fact is taken, and the model stays the one detected or named.
    const answering = await tuiRuntime.runPromise(Models.answering(available, Models.logins))
    if (answering?.unjudged === true) available = { ...available, unjudged: true }
  }
  const seat = requestedSeat ?? available.defaultSeat
  if (seat === undefined) {
    console.error(Setup.guidance(await tuiRuntime.runPromise(Models.logins(process.env))))
    process.exit(1)
  }
  // A replay is an offline fixture that spends no tokens, so it stays out of the machine's daily ledger.
  const spending = budget === undefined
    ? {}
    : seat.startsWith("replay:")
    ? { budget: { ...(budget.tokens === undefined ? {} : { tokens: budget.tokens }) } }
    : { budget, ledger: Spend.ledger() }
  const host = Host.make({
    plugin: parsed.plugin,
    cwd,
    environment: available.environment,
    available,
    approvals,
    explicitApprovals: Approvals.explicitAll(process.env, values.approve),
    // Replay is an explicit offline fixture; its claims still receive evidence checks.
    ...(parsed.plugin === "supervised" && seat.startsWith("replay:") ? { judge: ScriptedJudge.layerAll } : {}),
    ...(box === undefined ? {} : { box: Box.workspace(process.env, box) }),
    ...spending
  }, tuiRuntime)

  if (values.print !== undefined) {
    const conversation = Print.conversation(
      cwd,
      values.continue === true,
      (failure) => console.error(Failures.line("session", failure, `Details: ${Log.path()}`)),
      host.plugin
    )
    if ("error" in conversation) {
      await host.dispose()
      console.error(conversation.error)
      process.exit(1)
    }
    const outcome = await Print.run({
      host,
      conversation,
      prompt: values.print,
      workerSeat: replay === undefined ? available.workerSeat ?? seat : seat,
      model: values.model,
      delegable: Models.delegable(available.models),
      onNotice: (line) => console.error(line)
    })
    await host.dispose()
    if (outcome._tag === "done") {
      console.log(outcome.answer)
      process.exit(0)
    }
    console.error(
      outcome._tag === "failed"
        ? [outcome.headline, outcome.line, ...(outcome.log === undefined ? [] : [`Details: ${outcome.log}`])].join("\n")
        : "Stopped"
    )
    process.exit(1)
  }

  // Only the interactive UI uses the flow controls and the terminal's native library.
  let flows: ReturnType<typeof FlowControls.make> | undefined
  try {
    await import("./native.ts")
    const [
      { createCliRenderer },
      { createRoot },
      { App },
      { createElement },
      { applyColorMode, colorModeOf },
      TargetApprovals,
      FlowControl
    ] = await Promise.all([
      import("@opentui/core"),
      import("@opentui/react"),
      import("./app.tsx"),
      import("react"),
      import("./theme.ts"),
      import("./target-approvals.ts"),
      import("./flow-control.ts")
    ])
    // App warms the host after first draw; discovery alone never imports a flow module.
    flows = FlowControl.make({ cwd, environment: available.environment, approvals: host.approvals! }, tuiRuntime)
    // A session is written with its first record, so one a person only looked around in has no file to continue.
    const resumeFile = connecting !== undefined
      ? existsSync(connecting.file) ? connecting.file : undefined
      : values.continue === true
      ? Session.latest(cwd)
      : undefined
    const branch = spawnSync("git", ["branch", "--show-current"], { cwd, encoding: "utf8" }).stdout?.trim()
    const renderer = await createCliRenderer({
      exitOnCtrlC: false,
      // Preserve Node's ignored SIGPIPE disposition: child-pipe errors belong
      // to their owning operation and must leave the terminal usable.
      exitSignals: ["SIGINT", "SIGTERM", "SIGQUIT", "SIGABRT", "SIGHUP", "SIGBREAK", "SIGBUS"],
      targetFps: 30
    })
    applyColorMode(renderer, colorModeOf(process.env))
    if (connecting === undefined) {
      Log.install()
      Debug.install()
    }
    createRoot(renderer).render(
      createElement(App, {
        host,
        seat,
        workerSeat: replay === undefined ? available.workerSeat ?? seat : seat,
        models: available.models,
        ...(replay === undefined ? {} : { seatOf: () => seat }),
        contextWindow: (id) => SeatResolver.contextWindowTokensFor(Seat.modelIdOf(id)),
        ...(resumeFile === undefined ? {} : { resume: resumeFile }),
        pickSession: values.resume === true && connecting === undefined,
        initialDraft: connecting?.draft,
        onConnect: (file, draft) => {
          run(parsed, { file, draft }).catch((error) => {
            console.error(Failures.line("startup", error, `Details: ${Log.path()}`))
            process.exit(1)
          })
        },
        flows,
        targets: TargetApprovals.make({ cwd }, tuiRuntime),
        ...(branch === undefined || branch === "" ? {} : { branch })
      })
    )
  } catch (error) {
    await flows?.dispose()
    await host.dispose()
    console.error(Failures.line("startup", error, `Details: ${Log.path()}`))
    process.exit(1)
  }
}

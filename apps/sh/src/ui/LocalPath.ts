import { Mount } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import { Effect } from "effect"
import { LOCAL_GUIDE, LOCAL_STEPS, LOCAL_SUMMARY, LOCAL_TITLE } from "../localPath.ts"
import { copyOnClick } from "./copyOnClick.ts"
import "./localPath.css"

/** Gives every step in the list a working Copy button. A refused copy selects the command instead. */
export const CopyCommand = Mount.make("CopyCommand", {}, (root: HTMLOListElement) =>
  Effect.callback<never>(() => {
    const stops = Array.from(root.querySelectorAll("li"), step => {
      const command = step.querySelector("code")!
      const status = step.querySelector("[aria-live]")!
      return copyOnClick(step.querySelector("button")!, command.textContent!, copied => {
        if (!copied) window.getSelection()?.selectAllChildren(command)
        status.textContent = copied ? "Copied" : "Selected"
      }, () => {
        status.textContent = "Copy"
      })
    })
    return Effect.sync(() => stops.forEach(stop => stop()))
  }))

export const renderLocalPath = <Msg>(h: Html.H<Msg>) =>
  h.section.class("landing-local").attr("aria-labelledby", "local-title").children(
    h.div.class("local-intro").children(
      h.span.class("landing-label").children("Local"),
      h.h2.attr("id", "local-title").children(LOCAL_TITLE),
      h.p.children(LOCAL_SUMMARY),
      h.a.attr("href", LOCAL_GUIDE.href).attr("target", "_self").children(LOCAL_GUIDE.label),
    ),
    h.ol.class("local-steps").onMount(CopyCommand()).children(
      LOCAL_STEPS.map(({ id, title, command, copies, note }) =>
        h.li.key(id).children(
          h.p.children(title),
          h.div.class("local-command").children(
            h.code.children(command),
            h.button.attr("type", "button").children(
              h.span.attr("aria-live", "polite").children("Copy"),
              h.span.class("local-copies").children(` ${copies}`),
            ),
          ),
          note === null ? null : h.small.children(note),
        ),
      ),
    ),
  )

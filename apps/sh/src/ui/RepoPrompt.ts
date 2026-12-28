import { Mount } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import { Effect } from "effect"
import claude from "../../../../packages/ci/scripts/site/tools/claude-code.svg"
import openai from "../../../../packages/ci/scripts/site/tools/openai.svg"
import pi from "../../../../packages/ci/scripts/site/tools/pi.svg"
import opencode from "../../../../packages/ci/scripts/site/tools/opencode.svg"
import { question, REPO_PROMPT } from "../repoAdvice.ts"
import { copyOnClick } from "./copyOnClick.ts"
import "./repoPrompt.css"

export { REPO_PROMPT }

// Match the CI site's copy.js, scoped to each landing page mount.
export const CopyPrompt = Mount.make("CopyPrompt", {}, (root: HTMLDivElement) =>
  Effect.callback<never>(() => {
    const button = root.querySelector("button")!
    const status = button.querySelector("[aria-live]")!
    const preview = root.querySelector("details")!
    const hint = root.querySelector("summary")!
    const prompt = root.querySelector("p")!
    const excerpt = matchMedia("(hover: hover)").matches ? `“ ${question}… ”` : "Preview prompt"
    hint.textContent = excerpt

    function dismiss(event: KeyboardEvent) {
      if (event.key === "Escape" && preview.open) {
        preview.open = false
        hint.focus()
      }
    }

    const stop = copyOnClick(button, REPO_PROMPT, copied => {
      if (!copied) {
        preview.open = true
        window.getSelection()?.selectAllChildren(prompt)
      }
      button.classList.toggle("manual", !copied)
      hint.classList.toggle("copied", copied)
      hint.textContent = copied ? "✓ Paste into your coding agent" : "Preview prompt"
      status.textContent = copied ? "Copied" : "Selected · copy manually"
      window.dispatchEvent(new Event(copied ? "smithers:prompt_copy" : "smithers:copy_fallback"))
    }, () => {
      button.classList.remove("manual")
      hint.classList.remove("copied")
      hint.textContent = excerpt
      status.textContent = "Copy Prompt"
    })

    root.addEventListener("keydown", dismiss)
    return Effect.sync(() => {
      stop()
      root.removeEventListener("keydown", dismiss)
    })
  }))

export const renderRepoPrompt = <Msg>(h: Html.H<Msg>) =>
  h.div.class("repo-prompt").children(
    h.h2.children("How could Smithers help your repo?"),
    h.div.class("prompt").onMount(CopyPrompt()).children(
      h.button.attr("type", "button").children(
        h.span.class("agents").attr("aria-hidden", "true").children(
          [claude, openai, pi, opencode].map(src => h.img.key(src).attr("src", src).attr("alt", "")),
        ),
        h.span.attr("aria-live", "polite").children("Copy Prompt"),
      ),
      h.details.children(
        h.summary.attr("aria-label", "Preview prompt").children("Preview prompt"),
        h.p.children(REPO_PROMPT),
      ),
    ),
  )

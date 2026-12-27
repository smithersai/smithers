import type { renderRepoNav } from "./RepositoryViews.ts"
import type { Html } from "@effect/ui/html"
import { CI_URL, FLOWS_GUIDE_URL, HOSTED_ENVELOPE, renderWordmark } from "./LandingView.ts"

export const ADMISSION_REASON =
  `The hosted sandbox preview opens repositories a hosting operator has added. ${HOSTED_ENVELOPE}`
export const LOCAL_NO_LIMIT = "Run Smithers on your own machine with no repository size limit."

/** The class of a signed-out or unadmitted screen, drawn in the landing page's palette. */
export const GATE_CLASS = "sh-auth-gate sh-gate"

/** What the screen is and why it stops here. The caller places its one action after these. */
export const renderGateHeader = <Msg>(h: Html.H<Msg>, title: string, reason: string, repository?: ReturnType<typeof renderRepoNav<Msg>>) => [
  h.a.class("sh-gate-brand").attr("href", "/").attr("target", "_self").attr("aria-label", "Smithers").children(renderWordmark(h)),
  repository ?? null,
  h.p.class("sh-gate-eyebrow").attr("id", "terminal").children("Hosted Sandbox Preview"),
  repository ? h.h2(title) : h.h1(title),
  h.p.class("sh-gate-reason").children(reason),
] as const

/** The local paths, which need no sign-in and no admission. */
export const renderGateLocal = <Msg>(h: Html.H<Msg>) =>
  h.nav.class("sh-gate-local").attr("aria-label", "Run locally").children(
    h.p.children(LOCAL_NO_LIMIT),
    h.div.class("sh-row").children(
      h.a.attr("href", FLOWS_GUIDE_URL).attr("target", "_blank").attr("rel", "noopener noreferrer").children("Durable flows"),
      h.a.attr("href", CI_URL).attr("target", "_blank").attr("rel", "noopener noreferrer").children("smithers-ci"),
      h.a.attr("href", "/docs").attr("target", "_self").children("Docs"),
    ),
  )

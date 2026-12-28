import { renderLocalPath } from "./LocalPath.ts"
import { renderRepoPrompt } from "./RepoPrompt.ts"
import { cloudSalesEnabled } from "../protocol/CloudAccess.ts"
import { Html } from "@effect/ui/html"

const Products = Html.customElement({ tag: "smithers-products" })

const SOURCE_URL = "https://github.com/smithersai/smithers"
export const CI_URL = "https://ci.smithers.sh/"
export const FLOWS_STUDIO_URL = "https://flows.smithers.sh/"
export const TREES_URL = "https://trees.smithers.sh/"
export const FLOWS_GUIDE_URL = "/docs/durable-flows/"

export const LANDING_TAGLINE = "Optimizing agentic workflows"
export const LANDING_TITLE = `Smithers · ${LANDING_TAGLINE}`
export const CI_DESCRIPTION = "CI that optimizes itself to your codebase."

/** The hosted sandbox preview's import envelope (README: 100 files, 4 MiB in total). */
export const HOSTED_ENVELOPE = "Public GitHub repositories under 100 files and 4 MiB."

export const PROJECTS = [
  {
    id: "ci", name: "Smithers CI", href: CI_URL,
    description: "Run only the checks your changes affect.",
    icon: "M3 12l6 6L21 6M3 5h6M3 20h18",
  },
  {
    id: "flows", name: "Smithers Flows", href: FLOWS_STUDIO_URL,
    description: "Build a workflow on the canvas and export its code.",
    icon: "M3 9h6v6H3zM15 3h6v6h-6zM15 15h6v6h-6zM9 12h3V6h3m-3 6v6h3",
  },
  {
    id: "vibe", name: "VibeLang", href: "https://vibelang.sh/play",
    description: "Rewrite TypeScript in the VibeLang playground.",
    icon: "M2 12h3l3-8 4 16 4-16 3 8h3",
  },
  {
    id: "agent", name: "Smithers Agents", href: "/agents",
    description: "Configure an agent for your connected model.",
    icon: "M8 4V2h8v2M5 7h14v13H5zM2 11v5m20-5v5M9 12v2m6-2v2",
  },
  {
    id: "factory", name: "Smithers Factory", href: "https://factory.smithers.sh",
    description: "Build software from editable prompts.",
    icon: "M2 7l10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5",
  },
  {
    id: "trees", name: "Smithers Trees", href: TREES_URL,
    description: "Give every branch or agent its own low-disk folder.",
    icon: "M12 21V9m0 6l-5-4m5 1l5-4M12 9L8 5m4 4l4-4",
  },
  {
    id: "source", name: "Open Source", href: "/open-source",
    description: "Browse libraries, source code and package downloads.",
    icon: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  },
] as const

/** The surrounding heading names the product. */
export const renderWordmark = <Msg>(h: Html.H<Msg>) =>
  h.span.class("landing-wordmark").attr("aria-hidden", "true").children(
    h.img.attr("src", "/icon.svg").attr("width", "36").attr("height", "36").attr("alt", ""),
    "Smithers",
  )

export const renderLanding = <Msg>(h: Html.H<Msg>) =>
  h.div.class("landing").children(
    h.header.class("landing-header").children(
      h.div.class("landing-id").children(
        h.h1.class("landing-title").attr("aria-label", "Smithers").children(renderWordmark(h)),
        Products(h).attr("current", "home"),
      ),
      h.p.class("landing-tagline").children(LANDING_TAGLINE),
      h.nav.class("landing-top").attr("aria-label", "Site").children(
        h.a.attr("href", "/pricing").attr("target", "_self").children(cloudSalesEnabled(import.meta.env.SH_CLOUD_SALES) ? "Pricing" : "Waitlist"),
        h.a.attr("href", "/docs").attr("target", "_self").children("Docs"),
        h.a.attr("href", "/brand").attr("target", "_self").children("Brand"),
        h.a.attr("href", SOURCE_URL).children("GitHub"),
      ),
    ),
    h.main.class("landing-grid").children(
      h.a.class("landing-ci").attr("href", CI_URL).children(
        h.span.class("landing-label").children("Featured"),
        h.h2.children("Smithers CI"),
        h.p.children(CI_DESCRIPTION),
        h.span.class("landing-open").children("Explore Smithers CI"),
      ),
      renderLocalPath(h),
      renderRepoPrompt(h),
      h.h2.class("landing-section").children("Smithers ecosystem"),
      PROJECTS.map(({ id, name, href, description, icon }) =>
        h.a.key(id).class("landing-project").attr("href", href).attr("target", "_self").children(
          h.svg.class(`project-icon icon-${id}`).attr("aria-hidden", "true").attr("viewBox", "0 0 24 24")
            .children(h.path.attr("d", icon)),
          h.h3.children(name),
          h.p.children(description),
        ),
      ),
    ),
  )

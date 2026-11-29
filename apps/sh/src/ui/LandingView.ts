import type { Html } from "@effect/ui/html"

const SOURCE_URL = "https://github.com/smithersai/smithers"

/** The Smithers box-drawing wordmark, matching @smthrs/ui Wordmark.tsx geometry. */
const WORDMARK: ReadonlyArray<string> = [
  "███████╗███╗   ███╗██╗████████╗██╗  ██╗███████╗██████╗ ███████╗",
  "██╔════╝████╗ ████║██║╚══██╔══╝██║  ██║██╔════╝██╔══██╗██╔════╝",
  "███████╗██╔████╔██║██║   ██║   ███████║█████╗  ██████╔╝███████╗",
  "╚════██║██║╚██╔╝██║██║   ██║   ██╔══██║██╔══╝  ██╔══██╗╚════██║",
  "███████║██║ ╚═╝ ██║██║   ██║   ██║  ██║███████╗██║  ██║███████║",
  "╚══════╝╚═╝     ╚═╝╚═╝   ╚═╝   ╚═╝  ╚═╝╚══════╝╚═╝  ╚═╝╚══════╝",
]

const INK: Readonly<Record<string, string>> = {
  "█": "M0 0h10v18H0z",
  "═": "M0 5h10v2H0zM0 11h10v2H0z",
  "║": "M2 0h2v18H2zM7 0h2v18H7z",
  "╔": "M2 5h8v2H4v11H2zM7 11h3v2H9v5H7z",
  "╗": "M0 5h9v13H7V7H0zM0 11h4v7H2v-5H0z",
  "╚": "M2 0h2v11h6v2H2zM7 0h2v5h1v2H7z",
  "╝": "M7 0h2v13H0v-2h7zM2 0h2v7H0V5h2z",
}

const renderWordmark = <Msg>(h: Html.H<Msg>) =>
  h.svg
    .class("landing-wordmark")
    .attr("aria-hidden", "true")
    .attr("viewBox", `0 0 ${WORDMARK[0]!.length * 10} ${WORDMARK.length * 18}`)
    .attr("width", "608")
    .attr("height", "104")
    .children(
      WORDMARK.map((line, row) =>
        h.g.key(`row-${row}`).children(
          [...line].flatMap((cell, col) => {
            const d = INK[cell]
            return d
              ? [
                  h.path
                    .key(`c-${row}-${col}`)
                    .attr("d", d)
                    .attr("transform", `translate(${col * 10} ${row * 18})`),
                ]
              : []
          }),
        ),
      ),
    )

export const renderLanding = <Msg>(
  h: Html.H<Msg>,
  options: { readonly authenticated: boolean; readonly authMode: "github" | "dev" },
) => {
  const signInHref =
    options.authMode === "github"
      ? "/api/auth/sign-in?return=%2Fapp"
      : "/auth/github?returnTo=%2Fapp"

  return h.div.class("landing").children(
    h.nav.class("landing-top").attr("aria-label", "Site").children(
      h.a
        .attr("href", "https://ci.smithers.sh")
        .attr("target", "_blank")
        .attr("rel", "noopener noreferrer")
        .children("CI"),
      h.a.attr("href", "/docs").attr("target", "_self").children("Docs"),
      h.a.attr("href", "/app").children("Host a repo"),
      h.a
        .attr("href", SOURCE_URL)
        .attr("target", "_blank")
        .attr("rel", "noopener noreferrer")
        .children("Source"),
      options.authenticated
        ? null
        : h.a
            .class("landing-signin")
            .attr("href", signInHref)
            .attr("target", "_self")
            .children("Sign in with GitHub"),
    ),
    h.div.class("landing-hero").children(
      h.header.class("landing-header").children(
        h.h1.class("landing-title").attr("aria-label", "Smithers").children(renderWordmark(h)),
      ),
      h.main.class("landing-body").children(
        h.p.class("landing-tagline").children("Automate maintaining your codebase"),
        h.nav.class("landing-actions").attr("aria-label", "Start").children(
          h.a
            .class("landing-btn landing-btn-solid")
            .attr("href", "/app")
            .children(options.authenticated ? "Open Smithers" : "Get started for free"),
          h.a
            .class("landing-btn landing-btn-outline")
            .attr("href", "/smithersai/smithers")
            .children("Explore live repo"),
        ),
        h.section.class("landing-paths").attr("aria-label", "Ways to contribute").children(
          h.article.class("landing-card").children(
            h.div.class("landing-path-head").children(
              h.h2("Bring your own agent"),
              h.span.class("landing-badge landing-badge-success").children("Free"),
            ),
            h.p("Attach Claude Code, Codex, Antigravity, or Cursor locally over MCP."),
          ),
          h.article.class("landing-card").children(
            h.div.class("landing-path-head").children(
              h.h2("Fork & maintain"),
              h.span.class("landing-badge").children("Your fork"),
            ),
            h.p(
              "Fork any repo in one click and work with full maintainer branches, stack, and PRs.",
            ),
          ),
          h.article.class("landing-card").children(
            h.div.class("landing-path-head").children(
              h.h2("Cloud sandboxes"),
              h.span.class("landing-badge landing-badge-muted").children("Pay as you go"),
            ),
            h.p(
              "Run Cloudflare branch sandboxes, terminals, and CI jobs on prepaid credits (~$0.15/hr).",
            ),
          ),
        ),
      ),
    ),
    h.footer.class("landing-footer").children(
      h.a
        .attr("href", SOURCE_URL)
        .attr("target", "_blank")
        .attr("rel", "noopener noreferrer")
        .children("GitHub"),
    ),
  )
}

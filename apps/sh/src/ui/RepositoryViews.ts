import type { Html } from "@effect/ui/html"
import { pageSize, type PublicOwner } from "../client/PublicOwner.ts"
import { profilePath, recordings, repositoryPath, repositoryViews } from "../protocol/RepositoryViews.ts"
import { renderWordmark } from "./LandingView.ts"

export const renderOwner = <Msg>(
  h: Html.H<Msg>, login: string, profile: PublicOwner | null, error: string | null, page: number, go: (page: number) => Msg,
) => {
  const owner = profile?.owner
  const name = owner?.login ?? login
  const github = "https://github.com/" + name
  const link = (url: string, text: string) => h.a.attr("href", url).attr("target", "_self").children(text)
  const published = recordings.filter(item => item.owner === name.toLowerCase())
  return h.main.class("sh-gate sh-profile").children(
    h.header.children(h.a.class("sh-gate-brand").attr("aria-label", "Smithers").attr("href", "/").children(renderWordmark(h))),
    h.div.class("sh-profile-body").children(
      h.aside.children(
        owner ? h.img.attr("src", github + ".png?size=320").attr("alt", "").attr("width", "144").attr("height", "144") : null,
        h.h1(owner?.name || name),
        h.p("@" + name),
        owner?.bio ? h.p(owner.bio) : null,
        link(github, "View on GitHub"),
        owner ? link(owner.type === "Organization" ? "https://github.com/orgs/" + name + "/projects" : github + "?tab=projects", "Public projects ↗") : null,
      ),
      h.section.children(
        published.length ? h.section.class("sh-published").children(
          h.h2("Published factories"),
          published.map(({ project, revision }) => h.div.key(project).children(
            link("https://factory.smithers.sh/" + project, project + "-factory"),
            h.span("Recording · " + revision.slice(0, 8)),
            link(repositoryPath(name, project), "Target · " + project),
          )),
        ) : null,
        h.h2(owner ? "Public repositories · " + owner.public_repos : "Public repositories"),
        error ? h.div.children(h.p.attr("role", "alert").children(error),
          h.button.class("sh-btn").on("click", go(page)).children("Retry"))
          : !profile ? h.p.attr("role", "status").children("Loading public repositories…")
          : h.div.children(
              profile.repositories.length === 0 ? h.p("No public repositories on this page.") : null,
              profile.repositories.map(repo => {
                const views = repositoryViews(name, repo.name)!
                return h.article.key(repo.name).children(
                  h.h3.children(link(repositoryPath(name, repo.name), repo.name)),
                  repo.description ? h.p(repo.description) : null,
                  h.div.class("sh-profile-meta").children(
                    repo.fork ? h.span("Fork") : null, repo.language ? h.span(repo.language) : null,
                    h.span("★ " + repo.stargazers_count),
                    views.recording ? link(views.factory, "Factory") : null,
                    link(views.terminal, "Terminal"),
                  ),
                )
              }),
            ),
        h.nav.attr("aria-label", "Repository pages").children(
          page > 1 ? h.button.class("sh-btn").on("click", go(page - 1)).children("Previous") : null,
          owner && owner.public_repos > page * pageSize ? h.button.class("sh-btn").on("click", go(page + 1)).children("Next") : null,
        ),
      ),
    ),
  )
}

export const renderRepoNav = <Msg>(
  h: Html.H<Msg>, owner: string, name: string, sales: boolean, sourceCommit?: string, compact = false,
) => {
  const views = repositoryViews(owner, name)
  if (!views) return null
  const link = (url: string, text: string) => h.a.attr("href", url).attr("target", "_self").children(text)
  const { recording } = views
  return h.section.class("sh-repo-nav").children(
    h.h1.class("sh-repo-path").attr("aria-label", owner + "/" + name).children(link(profilePath(owner), owner), "/", name),
    h.nav.attr("aria-label", "Repository").children(
      link(views.code, "Code"), link(views.factory, "Factory"),
      h.a.attr("href", "#terminal").attr("target", "_self").attr("aria-current", "page").children("Terminal"),
    ),
    recording ? h.div.class("sh-recording").children(
      h.strong("Recording"),
      link(repositoryPath(recording.owner, recording.project + "-factory"), recording.project + "-factory"),
      link("https://github.com/" + recording.owner + "/" + recording.project + "-factory/tree/" + recording.revision, recording.revision.slice(0, 8)),
      h.span("→"), link(repositoryPath(recording.owner, recording.project), recording.project),
      h.span("Example output · no target commit"),
      link(views.dashboard, "Run dashboard"),
    ) : null,
    sourceCommit && /^[0-9a-f]{40}$/.test(sourceCommit)
      ? link(views.code + "/tree/" + sourceCommit, "Imported source · " + sourceCommit.slice(0, 8)) : null,
    h.details.children(
      h.summary("Contribute from a fork"),
      h.p("Use your own runner and model account. Local work uses no Smithers credits."),
      link(views.code + "/fork", "Fork on GitHub ↗"),
      h.pre.children(h.code("gh repo fork " + views.slug + " --clone\ncd ./" + views.slug.split("/")[1] + "\ngit switch -c my-change")),
      h.p("Review the code before running it. Include the revision, test commands and results in your pull request for maintainers to verify."),
      link(views.code + "/compare", "Compare changes ↗"),
      h.p(sales
        ? "A Cloud fork uses prepaid credit. Review your balance, session limit and maximum charge before starting. Model costs are separate."
        : "Cloud forks are invite-only. Use a local fork for repositories outside the preview."),
      compact ? null : link("/cloud", sales ? "Cloud usage & credits" : "Cloud access"),
    ),
  )
}

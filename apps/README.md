# apps

The applications in this repository, as pnpm workspace members (`apps/*` in
`pnpm-workspace.yaml`). Libraries live under `packages/`; see
[the library catalog](../docs/libraries.md).

| Path | Name | What it is |
| --- | --- | --- |
| [`apps/mvp/`](mvp/AGENTS.md) | `@smthrs/mvp` | The Cloudflare host, database, and shared contracts for the [Smithers browser workbench](https://github.com/smithersai/gui/tree/3a0305e5704beaba6bb78526760c6117df547c30/web/workbench). |
| [`apps/site/`](site/docs/UI-DOCS.md) | `@smithers/site` | The smithers.sh landing page and docs. `apps/site/docs-redirect/` is the Worker that redirects the retired `<slug>.smithers.sh` library docs sites. |
| [`apps/tui/`](tui/README.md) | `smithers-tui` | The terminal coding agent. |
| `apps/maintainer-site/` | `@smthrs/maintainer-site` | The maintainers' local site: the decision queue and the e2e GIFs. |
| [`apps/bug-worker/`](bug-worker/README.md) | `@smthrs/bug-worker` | The bug.smithers.sh intake that `smthrs bug` posts to. |
| `apps/bazel-site/` | — | The static bazel.smithers.sh explainer for Bazel engineers. |
| `apps/patterns-site/` | — | The static patterns.smithers.sh page. |
| `apps/vibelang/` | `@smthrs/vibelang-site` | The VibeLang coding factory app (`vibelang.smithers.sh`) with Lean 4 reference specs. |

The [archived Electrobun prototype](https://github.com/smithersai/smithers/tree/b27d6b95153a375ee7000625cc4253de0b2c7018/apps/vibelang-desktop) includes its acceptance tests, build instructions, and the corresponding web app in the same revision.

The old app (`apps/app`), its edge Worker (`apps/server`) and the Go backend
were removed on 2026-10-21. Read them with
`jj file show -r 78407fce59dd <path>`.

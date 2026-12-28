---
title: "Smithers Cloud"
description: "Join the private waitlist for Smithers Cloud or configure an approved repository after you receive an invitation."
---

**Invite-only private alpha.** Local and self-hosted CI are free. [Request an invite](https://ci.smithers.sh/invite) with your email and a public GitHub repository URL to join the private waitlist. We review each request. Joining the waitlist does not grant access.

You can [run the local benchmark](getting-started/quickstart.md) without an account.

{{cloud-arch}}

## For invited teams

Use the repositories and services listed in your invitation. [Contact support](mailto:support@smithers.sh) if you need help with an existing account.

### 1. Shared remote cache

Name the cache in your invitation and its token:

```sh
export SMITHERS_CACHE_URL="https://build.smithers.sh"
export SMITHERS_CACHE_TOKEN="<your-token>"
smithers-ci check
```

`check` sends the token only to `SMITHERS_CACHE_URL`, never to an endpoint that a repository declares in `WORKSPACE.ts`.

Every check hashes its exact inputs. Hits restore verified outputs from `/ac` and `/cas` instead of rerunning.

### 2. Split read/write cache trust

Prevent untrusted pull requests from poisoning shared cache entries by splitting credentials:

| Environment                        | Token scope        | Behavior                                              |
| ---------------------------------- | ------------------ | ----------------------------------------------------- |
| Pull requests & local guest agents | Read-only token    | Reads verified passes; never publishes.               |
| Protected default branch (`main`)  | Read + write token | Publishes verified results for future PRs and agents. |

The server enforces the split. See [Caching & trust](concepts/cache.md) for full details.

### 3. Cooperative builds (co-builds)

The publishing jobs of your generated GitHub workflow can share identical checks. If two jobs start the same uncached check together, one runs it and the other reuses the published result.

1. Set `SMITHERS_COBUILD_OFFLINE: "true"` on each deterministic, offline step of your original workflow.
2. Run `smithers-ci apply`.
3. Set the repository variable:

```sh
gh variable set SMITHERS_COBUILD --body true
```

`SMITHERS_COBUILD` has no effect on `smithers-ci check`. See [Cooperative builds](concepts/github-actions.md#cooperative-builds).

### 4. Hosted warm runners & GitHub App

After your repository is approved, generate the hosted workflow configuration:

```sh
smithers-ci setup --hosted
```

This prepares the configuration. Hosted runs require installation, repository approval and capacity on the deployment.

### 5. Managed predictive ordering classifier

Use [Predictive CI](predictive-ci.md) to evaluate ordering on your own history. Keep required checks enabled.

### 6. Model usage

Model calls can incur charges from your model provider. Check your account limits before enabling them.

### 7. Remote MCP for coding agents

Connect any MCP-compatible coding agent directly to your repository:

```text
https://smithers.sh/<owner>/<repo>/mcp
```

See [Connect your coding agent](getting-started/agents.md) for client configs and `$smithers-ci` skill setup.

# Connect an agent

Your agent can guide an open Grove tab, show captions and open your browser workspace. It cannot read files, change branches or run commands through Grove. Opening a folder or public repo in the browser needs no login.

## Connect from Grove

1. Open [Grove](/), choose **Connect agent** and select your coding agent.
2. Paste the prompt in your project. It asks your agent to add Grove as a remote MCP server and open browser sign-in.
3. Sign in with GitHub or email and review the access request. Return to Grove and approve only if the code matches the one your agent shows.
4. Choose **Enter Grove** or ask for a tour.

## Set up manually

Add a Streamable HTTP server named `grove` with URL `https://grovefs.org/mcp`. Use your client's built-in OAuth login. Prefer project settings. If your client only supports adding servers for every project, confirm that scope first. Never paste a private header, key or authorization link into chat.

For Codex CLI, these commands add the server to your user configuration and open sign-in.

```sh
codex mcp add grove --url https://grovefs.org/mcp
codex mcp login grove
```

In Claude Code, add the server for the current project, then use `/mcp` to authenticate Grove.

```sh
claude mcp add --transport http --scope local grove https://grovefs.org/mcp
```

If a client needs a restart before it can see the tools, reopen your project and paste the invitation again. Reuse an existing Grove server if its URL matches.

## Pair the tab

Call `connect_grove` with the invitation as `invite`. For a new tab, call `create_grove_session` and share the one-time browser link with the user. Show the comparison code. Leave approval to the user. The code lasts three minutes.

Pass the returned `tab` to `get_grove_state` and all later tools. Wait for both `paired` and `browserConnected` to be true before reporting success. The panel closes automatically. Only run the optional repo comparison or send branch names and byte counts with separate permission.

## Storage and consent

The [tab meter](storage.md) is local. Pairing grants no access to its totals, paths or edits. To show a separate estimate, ask first about running the read-only comparison and sending the result. Offer anonymous branch labels. Only the approved labels and two byte counts belong in the estimate. Use **Clear result** to return to the benchmark.

## Disconnect

Choose **Agent connected** and then **Disconnect** to end access to this tab. **New invite** replaces the previous pairing. A tab connection lasts up to 24 hours. Your client's account authorization is separate. To sign out in Codex, run `codex mcp logout grove`.

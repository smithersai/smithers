# Connect an agent

Your agent can guide an open Grove tab, show captions and open your browser workspace. It cannot read files, change branches or run commands through Grove. Opening a folder or public repo in the browser needs no login.

## This computer

Use this route for a desktop browser and an agent running on the same computer. It needs a local stdio MCP client, Bun, and a browser that permits a loopback WebSocket. Grove sign-in, Cloud and sync are unnecessary. A remote agent, container or SSH session on another host cannot use this computer’s loopback address.

1. Load [the workspace](/app/). Choose **Connect agent** and **This computer**. Download [the helper](/grove-local.mjs) and review it before running it. The page and download need the network initially. Keep the file in a directory you trust.
2. Copy the local instructions into your agent. If your client needs manual setup, add the command below as a stdio MCP server named `grove-local` for this session. Substitute your file's absolute path. Use a trusted working directory. Do not install anything, persist settings or change the project without separate approval.
3. Have the agent call `start_local_pairing`. Enter its port in this tab, choose **Compare code** and allow the browser's local access prompt only if you trust this device. Compare the eight characters with the code your agent shows within three minutes. If they differ, decline.
4. Choose **Approve match** yourself. The panel closes. Ask the agent to call `get_grove_state` with no arguments. Both `paired` and `browserConnected` must be true.

```sh
bun --no-env-file --no-install /absolute/path/to/grove-local.mjs
```

**What you grant.** One helper process can guide one tab for up to one hour. It gets the current section, such as the workspace or a tour chapter. It can navigate the tour, open the workspace and show or clear captions. It has no file, shell, account, edit, estimate or sync tools. The helper is a normal local program. Review the source and trust the runtime before allowing it to run. Your agent may have separate tools and may use an online model that receives tool results. A fully offline experience also requires a local agent and model.

**End access.** Select **Agent connected** and **Disconnect**, ask the agent to call `disconnect_grove`, or stop the helper. A reload ends local pairing and also discards tab edits. Disconnecting keeps the edits. Local connections never resume automatically. Browser permission to contact local services is separate and can be removed in site settings.

**If it fails.** Check that the helper and browser run on the same machine. Ask the client to cancel an old invitation with `disconnect_grove` and request a fresh port. Review the browser's local network permission for Grove. If your browser or organization blocks loopback, keep working unpaired or use another supported browser. Keep browser safeguards enabled. No local failure switches you to Cloud.

## Grove Cloud

Use this optional online route for an agent on another device or a client that supports only remote MCP. The browser contacts Grove when you select it. The agent signs in and Grove relays section updates, navigation and captions. An approved estimate can also pass through Grove. This connection requires network access and cannot work offline. It does not turn on workspace sync.

1. Open [Grove](/), choose **Connect agent**, then **Grove Cloud** and select your coding agent.
2. Paste the prompt in your project. It asks your agent to add Grove as a remote MCP server and open browser sign-in.
3. Sign in with GitHub or email and review the access request. Return to Grove and approve only if the code matches the one your agent shows.
4. Choose **Enter Grove** or ask for a tour.

### Set up Cloud manually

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

### Pair the hosted tab

Call `connect_grove` with the invitation as `invite`. For a new tab, call `create_grove_session` and share the one-time browser link with the user. Show the comparison code. Leave approval to the user. The code lasts three minutes.

Pass the returned `tab` to `get_grove_state` and all later tools. Wait for both `paired` and `browserConnected` to be true before reporting success. The panel closes automatically. Only run the optional repo comparison or send branch names and byte counts with separate permission.

## Storage and consent

The [tab meter](storage.md) is local. Pairing grants no access to its totals, paths or edits. For a separate Cloud estimate, ask first about running the read-only comparison and sending the result. Offer anonymous branch labels. Only the approved labels and two byte counts belong in the estimate. Use **Clear result** to return to the benchmark.

### Disconnect from Cloud

Choose **Agent connected** and then **Disconnect** to end access to this tab. **New invite** replaces the previous pairing. A tab connection lasts up to 24 hours. Your client's account authorization is separate. To sign out in Codex, run `codex mcp logout grove`.

# 0179. Release an active sandbox slot after confirmed compute loss

Implementation decision, November 30, 2026.

An active slot accounts for sandbox compute. When a person presses Stop and the provider confirms that a previously started guest has disappeared, Smithers releases the slot. If the host lacks a filesystem checkpoint, the sandbox stays visible as **Recovery required**. The stored repository base and last flushed overlay remain available under their existing access controls. Later edits that existed only in the lost guest have no confirmed copy.

The container host records a pending start before it calls the provider. An unresolved start can still produce a live guest. Stop keeps its slot charged until the host obtains positive evidence that resolves the pending start. With the stop fence held, the host can then verify absence or checkpoint a live guest. An operation-bound receipt makes retries return the same outcome. A snapshot receipt identifies the files at the instant of capture.

The [browser regression](../../../../apps/sh/test/HostedTerminalBrowser.test.ts) exercises both a whole-container eviction with a dirty mount and a delayed provider start with a lost Stop observation. The [work note](../work/terminal-first-app-completion.md) records the observed outcomes.

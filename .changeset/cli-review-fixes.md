---
"@smthrs/cli": minor
---

Fix what `smthrs` lost, leaked or reported wrongly when something around it failed.

- `mcp serve` always answers with one JSON-RPC message per line. A proxy's error page, an empty answer or one over
  10 MiB becomes a JSON-RPC error that names the HTTP status.
- `mcp login` keeps waiting when a request without its state reaches the callback, gives up on a server that is silent
  for 30 seconds, and goes on without an installed browser. Concurrent logins each keep their token, and a damaged
  token file is refused, not replaced. `mcp_oauth_state_mismatch` is gone.
- `login` fails when the system keyring doesn't store the token, and warns before it sends one to another machine over
  `http://`. `localhost.example.com` is no longer treated as this machine.
- `CloudSession.signedIn` rejects for a login that can't be read, and refuses the person's saved login to an agent.
- `affected`, `bench`, `clean`, `install` and `target` start apart from the process that holds the cache token, as
  `build` and `test` do, and so does each of them after a global flag.
- `runner serve` keeps new files over 1 MiB that fit the job's limits, needs no `ps` on Linux to stop an agent's
  processes or an orphaned fetch, leaves a late steer with the host, continues a transcript after a partial write, and
  never replaces a job file it can't read.
- `fleet serve` removes every credential the journal's rules know before it cuts text, and `--once` fails when a report
  isn't taken.
- `node serve` stores entries in rows instead of rewriting the shard for each command. It converts an older file when it
  opens it; an older `smthrs` can't read that file afterwards. A failed hub answers 502 and a fault of the node 500.
- `host start` starts the previous service again when launchd refuses the new one.

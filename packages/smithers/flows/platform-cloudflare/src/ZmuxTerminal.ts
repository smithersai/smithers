/**
 * Native zmux v0.5 terminal commands. The host executes these argv arrays as
 * its explicit non-root uid:gid; the image owns the allowlisted daemon env.
 * No command starts another daemon, expands a repository path in a shell, or
 * binds a public listener.
 *
 * @since 1.0.0-rc.24
 */

/**
 * Probe the named retained PTY through the already-running daemon.
 *
 * @category commands
 * @since 1.0.0-rc.24
 */
export const probe = (name: string): ReadonlyArray<string> => [
  "zmux",
  "--no-spawn",
  "screen",
  name,
  "--format",
  "plain"
]

/**
 * Create one retained shell at the verified mount path. A duplicate-name
 * race is reconciled by probing again; never delete or respawn a live PTY.
 *
 * @category commands
 * @since 1.0.0-rc.24
 */
export const create = (name: string, cwd: string, shell = "/bin/bash --noprofile --norc"): ReadonlyArray<string> => [
  "zmux",
  "--no-spawn",
  "new",
  name,
  "--command",
  shell,
  "--cwd",
  cwd
]

/**
 * Attach through the image's private official-SDK stdio client. No outer
 * PTY: stdout/stdin carry bounded NDJSON, and the daemon owns the only PTY.
 * Every client starts native read-only with resize ignored. Worker authority
 * changes it using explicit mode frames; an exited shell never respawns.
 *
 * @category commands
 * @since 1.0.0-rc.24
 */
export const attach = (name: string, cols = 120, rows = 36): ReadonlyArray<string> => [
  "/usr/local/bin/smithers-terminal-attach",
  name,
  String(cols),
  String(rows)
]

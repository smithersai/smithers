---
title: "Troubleshooting"
description: "The failures @smthrs/std actually produces, what causes each one, and what to change: unbound services, unsatisfiable globs, refused anchors, hermetic pre-check rejections, and missing baselines."
---

Every failure here is a `StdError` with a `code` and a message. Find the code or
the message and read the matching section. The full code list is in the
[Flow reference](./reference/flows.md#failures).

## provider_unavailable: No search implementation is configured

**What happened.** `grep` or `glob` ran with `Search.layerNoop` bound, or with no
`Search` layer at all in a composition that defaulted to the refusal.

**What to change.** Bind a peer:
`PortableSearch.layer` for in-process search with no external binary, or
`NativeSearch.layer` when `rg` is on the path. See
[Bind the standard flows into a host](./guides/bind-the-standard-flows.md).

## A glob matches nothing, and the notice says why

**What happened.** A positive glob that no file under the root can match. The
most common cause is an absolute pattern: `/workspace/tests/**` against a root
of `/workspace` is read as the root-relative path `workspace/tests/**`.

**What to change.** Read `notice`. It names the reason, and where a leading path
duplicates the root, the root-relative pattern you probably meant. The other
reasons it reports are a directory that does not exist, a directory that is
never descended into (`.git`, `node_modules`, the checkpoint and test-baseline
scratch checkouts, and other caches or worktrees), and a hidden path
with `hidden` left false.

## A search found nothing because ignore files excluded paths

**What happened.** Both flows apply `.gitignore` rules from the search root and
nested directories, even outside Git repositories. `noIgnore` is an optional
boolean defaulting to `false`; explicit `false` is accepted and keeps those rules.

**What to change.** Pass `noIgnore: true` to include ignored paths. Hidden-file
and fixed directory skips still apply; use `hidden: true` for dot files.

## A search found nothing, and the result says retriedAsLiteral

**What happened.** The pattern contained regex metacharacters, matched nothing as
a regular expression, and matched something when re-run literally. The results
you are holding came from the literal reading.

**What to change.** Nothing is broken, but the answer is not the one you asked
for. If you meant a literal, pass `fixedStrings: true` so the intent is in the
call. If you meant a regular expression, the metacharacters are not doing what
you think they are.

## invalid_input: Invalid ripgrep options

**What happened.** One of the option combinations v1 refuses rather than guesses
at: `ignoreCase` with `smartCase`, `context` with `beforeContext` or
`afterContext`, or `maxCount` below 1.

**What to change.** The message names the constraint. Remove the conflicting
option or raise `maxCount` to at least 1. File-type registries are unsupported;
there is no `types` field.

## invalid_pattern: Unsupported ripgrep pattern

**What happened.** The pattern is outside Smithers Ripgrep ASCII v1. The message
names the construct: lookaround and special groups, backreferences and shorthand
classes such as `\d`, nested or empty character classes, class set operations,
non-ASCII characters, a pattern above 4,096 bytes, or a repetition count above
1,000. For a pattern that does not parse, it names the character and its column
and the escape that makes it literal:

```text
Unsupported ripgrep pattern "Rule({": "{" at column 6 is not a repetition count; write \{ for a literal brace
```

The standard `grep` and `glob` flows pass these messages to the cell verbatim.
A peer's own `invalid_pattern` text, such as `rg` stderr, stays private.

**What to change.** Rewrite the pattern inside the subset, or set
`fixedStrings: true` to search the text literally. The subset is the
intersection of Rust's regex crate and JavaScript's `RegExp`, so that both peers
compile it the same way.

## no_match: oldString does not occur in the file

**What happened.** The `edit` anchor is not in the file byte for byte. There is
no fuzzy apply, because a match that is not your bytes is an edit nobody
inspected.

**What to change.** Read the message. When any line of the anchor occurs in the
file, the message carries that region's **actual** raw bytes and its line range,
so you can re-anchor without re-reading. When no line of it occurs, the message
says so: this is the wrong file, or the region is not what you remember.

A `read` page is raw text with no line-number gutter for exactly this reason: a
line copied out of one is an anchor as it stands unless the notice says it was
clipped. A complete page with more lines in the file keeps `truncated: true`.
Continue at `endLine + 1` to read the next page. A byte limit ends the page on
a whole line. A long line can itself be clipped, which the notice discloses.

## invalid_input: oldString occurs N times

**What happened.** The anchor is not unique, and `edit` refuses rather than
silently changing the first occurrence.

**What to change.** The message lists every line the anchor sits on. Widen the
anchor with surrounding context, anchor by `startLine` and `endLine` instead, or
pass `replaceAll: true` if you mean all of them.

## no_match: lines do not hold expect

The requested lines differ from the `expect` string. The file is unchanged.

The error shows the current text at the requested lines. If the same string
matches exactly one range of whole lines elsewhere in the file, the error also
gives those line numbers. Check which range you meant before retrying with
`startLine`, `endLine` and the exact `expect` string.

## is_directory, binary_file, offset_out_of_range

**What happened.** `read` was aimed at a directory, at a file holding a NUL byte
or invalid UTF-8, or past the end of the file.

**What to change.** Use `ls` for a directory. Binary files are not readable
through this flow at all. For the offset, note that reading an empty file
returns an empty page rather than failing, so `offset_out_of_range` means a real
overshoot.

## permission_denied: Permission denied

**What happened.** The host refused the path, or the capability kernel did: a
symlink that escapes the workspace, a hard-linked file, or a missing grant. The
file exists; searching for it elsewhere will not help.

**What to change.** Grant the capability the call needs, or fix the path's
permissions on the host.

## response_too_large on read

**What happened.** The file is larger than 64 MiB. `read` decodes the whole
file to count its lines, so it refuses before loading one that large.

**What to change.** Search the file with `grep`, or print the line range you
need with `bash`.

## outside_declared_reads or outside_declared_writes

**What happened.** A hermetic `bash` call named an explicit path token that is
not covered by its own `reads` or `writes`. The message names the resolved path.

**What to change.** Add the path or its glob to the declaration, or drop to
`mode: "unhermetic"` if the command's paths cannot be declared up front. The
check is lexical and fail-closed: it reads the tokens in the command line, not
what the process will actually touch.

A bare name counts when the command writes it: `rm target`, `tee out.txt` and
`echo x > out.txt` write a file in the working directory, which `writes` must
cover. A path under `~` or `$HOME` is always refused, with the unexpanded path
in the message; write the absolute path and declare it.

## invalid_input: a command nested deeper than 32 levels

**What happened.** A hermetic `bash` call nested command substitutions, quotes,
shell `-c` arguments, or `eval` calls more than 32 levels deep. The pre-check
refuses text it cannot read in bounded time rather than run it unchecked.

**What to change.** Flatten the command, or use `mode: "unhermetic"`.

## invalid_input: a hermetic call that names a container

**What happened.** `mode: "hermetic"` together with `container`. A container has
its own filesystem, so host paths in `reads` and `writes` cannot describe it.

**What to change.** Use `mode: "unhermetic"` for a containerised command.

The same rule refuses a hermetic `script` whose `interpreter` is not a shell:
the pre-check reads shell text, and Python is not shell text. Run it
unhermetically, or express it as shell.

## invalid_input: Command not started: its arguments exceed the operating system's size limit (E2BIG)

**What happened.** The operating system refused to start the command because
its arguments are too large: one argument over 128 KiB on Linux, or all of them
over 1 MiB on macOS. A long heredoc in `command`, or a file's text passed in
`args`, is one such argument. For a `container` call the host's `docker exec`
carries the same arguments, so the same limit applies.

**What to change.** Send the text on standard input, which has no size limit.
Put a program and its data in `script`, or keep `command` short and pass the
data in `stdin`. Never put long text in `command` or `args`.

## provider_unavailable: this host has no container transport

**What happened.** A call named a `container` and no `Container` service was
bound, or `Container.layerNoop` was.

**What to change.** Bind `Container.layerCommand()` for the `docker` or `podman`
CLI, or drop the `container` field and run the command on the host.

The native CLI binds a transport only on a host sealed to one container: set
`SMITHERS_BASH_CONTAINER` to the container `bash` and `test` may reach. An
unsealed CLI host keeps refusing, because an existing Docker daemon is outside
its OS sandbox.

## provider_unavailable: no test runner is declared

**What happened.** `test` ran with `TestRunner.layerNoop` bound.

**What to change.** Bind `TestRunner.layer({ command, cwd })` with this
repository's own invocation. Until then, run the suite through `bash` with the
command the project's documentation gives, which is what the refusal message
says.

## not_found: no pristine base to compare against

**What happened.** `against: "base"` could not resolve a base commit. Either the
declared `baseRef` does not resolve, or neither `refs/flows/capture-base` nor
`HEAD` does.

**What to change.** A declared ref that does not resolve is an error rather than
a fallback, because a baseline against the wrong tree answers the attribution
question wrong. Fix the ref, or run `against: "workspace"`.

## invalid_input: the declared runner names no repository directory

**What happened.** `against: "base"` needs somewhere to check the base tree out,
and the runner declared neither `root` nor `cwd`.

**What to change.** Add `root` (the host path of the git repository) to the
`TestRunner.Runner` declaration. When the runner runs in a container, `cwd` is
the container's view of the same directory and `root` is the host's.

## A test run passes before and after a fix, or fails identically

**What happened.** Check `invalidProbe` on the result. A command that names a
test, a file, a module, an environment, or a program that does not exist never
reaches any code and still exits non-zero, so the exit code reads the same
before and after a correct fix.

**What to change.** `reason` says which kind of name failed to resolve, and
`evidence` says what the attribution rests on: the shell's own exit code, or
Jev's reading of the output and how sure it was. Repair the names and run it
again before drawing any conclusion. An empty `invalidProbe` on a `test` result
is an answer too, because the flow fails rather than reporting a run no judge
attributed.

## command_failed: rg exceeded the capture cap

**What happened.** One `rg` invocation produced more than
`NativeSearch.MAX_CAPTURE_BYTES` on a stream. The native peer refuses partial
output rather than returning an answer that could differ from the portable peer.

**What to change.** Narrow the search: pass a `root`, add globs, or lower
`limit`. A refusal to start `rg` at all is `provider_unavailable` instead.

## unsupported_content_type, response_too_large, timeout on webfetch

**What happened.** In order: a response that is not `text/*` and carries neither
`json` nor `xml`; a body above 5 MiB, checked against `content-length` first and
then while reading; or the request or body read exceeding `timeout`.

**What to change.** `webfetch` renders text, not binaries. `timeout` is in
seconds, defaults to 30, and is capped at 120, so a value above that is silently
lowered rather than honoured. For a raw body without HTML rendering, use `fetch`.

## unsupported: language server support is unavailable

**What happened.** `lsp` ran with `LanguageServer.layerNoop` bound.

**What to change.** Bind `NodeLanguageServer.layer({ command, cwd })` from
[`@smthrs/platform-node`](/api/platform-node) with a server that speaks LSP on
stdio, or implement the `LanguageServer` service yourself. The failures that
client reports, such as a server program inside the workspace, are in
[its troubleshooting page](../../../flows/platform-node/docs/troubleshooting.md).

Two other `lsp` failures are input errors: `A normalized absolute path is
required` means `path` was missing or relative for an operation that needs one,
and `1-based line and character are required` means a position operation was
missing its coordinates. Both are `invalid_input`. A `path` the guarded
filesystem denies fails with `permission_denied`.

## A write of captured output replaced a file with a fragment

**What happened.** A truncated `stdout`, `stderr`, or `tail` was written to a
file. Those fields are fragments: `bash` keeps the start and the end of what the
process printed and `test` keeps the tail, never the whole of it.

**What to change.** Check `stdoutTruncated`, `stderrTruncated`, or
`tailTruncated` before writing captured output anywhere.
[`@smthrs/harness`](/api/harness) reads the same flags and refuses the write for
you when it is the host running these tools.

## unsupported: HTTP host must support destination pinning

**What happened.** `fetch`, `http-post`, or `webfetch` ran with an `HttpClient`
that does not pin a request to the addresses the tool checked. A browser tab's
or a Cloudflare Worker's fetch client cannot, so the tools refuse there before
any lookup or request.

**What to change.** On Node.js or Bun, provide
`EgressHttpClient.layer(process.env)` from
[`@smthrs/platform-node`](/api/platform-node); `NodeHost` and `BunHost` already
install it. Where the platform owns the network, leave the web tools out of the
offered set.

## unsupported: HTTP host cannot resolve a hostname

**What happened.** The `HttpClient` pins destinations, but nothing provided
`@smthrs/kernel`'s `HttpClient.ResolveHost`. Its default refuses every name with
`ResolveHostUnavailable`, and the message carries the `hostname` and the
host's `reason`.

**What to change.** Provide the resolver from the same host as the pinning
client. `EgressHttpClient.layer` provides both, so compose it rather than a
pinning client on its own. A URL whose host is an IP literal needs no resolver.

## request_failed: Could not resolve HTTP destination

**What happened.** The host's resolver ran and failed, for example because the
name does not exist or DNS is unreachable.

**What to change.** Check the hostname and the host's DNS. The tools never send
a request to a name they could not check.

## invalid_input: at most one step can be in_progress

**What happened.** An `update_plan` call whose plan names two running steps. The
rule is enforced at decode time by the `Plan` schema and again in the handler,
because a host that calls the handler directly never decodes.

**What to change.** Mark one step `in_progress` and leave the rest `pending` or
`completed`.

## invalid_input: a patch names one file twice

**What happened.** An `apply_patch` input with two sections for the same path.
Every update hunk is derived from the file as it is on disk, so the second
section would start from an original the first has already replaced, and the
summary would report two modifications where one write survived.

**What to change.** Put several `@@` chunks inside one section, which is the
shape the parser already accepts.

## stale_read: Re-read before retrying

A coding run can replace an existing file only after its `read` flow has read
that version. `base_digest` is the full-file SHA-256 recorded by that read;
`current_digest` is the current full-file SHA-256, or `absent` for a missing file.
An unread existing file reports `base_digest: unread`. Pagination still records
the complete original bytes. Internal reads performed by `edit` or `apply_patch`
do not refresh the base. Re-read the file and rebuild the intended change.

Read bases belong to the authenticated coding session. A restarted host loses
its in-memory bases and requires new reads. A multi-file patch checks all source
and destination bases before applying any hunk. A stale refusal does not update
the bases or emit successful file diagnostics.

`provider_unavailable` means no trustworthy mutation settlement is available:
the provider may be missing, the transport may have failed, or its receipt may
be malformed. An attempted commit with unknown settlement revokes the affected
read bases. Re-read those paths before retrying after the provider recovers;
re-reading alone cannot enable a missing provider. The coding host never falls
back to an unconditional filesystem replacement.

A batch application failure reports `command_failed` with the stopped path and
durable prefix length. Earlier changes may remain, and the stopped path may
also have changed. Re-read every affected path and rebuild the patch. This is
not a stale preflight refusal or a successful patch; the host does not roll it
back with compensating writes.

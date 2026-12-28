# Host imports

`SdkRules` applies `forbidHostModules` to `src/**` for `library` and
`app-library` roles. The existing TypeScript AST analysis checks static imports,
re-exports, dynamic imports and require calls whose module is constant text,
and import types. Constant text is a string, or strings joined with `+` or a
template, where any part may be a `const` of the same file.

The rule rejects every `node:` and `bun:` specifier, including nested paths,
`bun`, and bare names recognized by Node's builtin registry, such as
`fs/promises`, `stream/web`, `http` and `worker_threads`. Type-only references
are checked unless a custom rule explicitly sets `allowTypeOnly: true`.

Host and component roles do not receive this rule. Platform services imported
from package roots such as `@smthrs/platform-node` remain allowed. Similarly
named npm packages and relative files are not treated as builtins.

This uses the library catalog's private `@smthrs/repo-targets` import-rule
machinery. The declaration stays platform neutral; builtin classification
runs in the Node-hosted checker. This rule checks module references, not
ambient globals or specifiers computed at run time, and reports nothing for
either. The browser gate covers both for the entry points it bundles: it refuses
an `import()` or `require()` whose module is an expression, and in a governed
module every read of `process`, `Bun` or `Deno` and every use of the global
object as a value (`src/HiddenHostAccess.ts`). The judgment checks ask about
the rest.

The tracked-file hygiene check fails closed on stale or sibling jj working
copies. It never repairs a workspace; commit or back up files before deliberate
recovery. Its error carries `code: "stale_workspace"` and the workspace directory.

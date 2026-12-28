/**
 * Account form requests, edited by hand to match the forms the catalog declares.
 * @since 1.0.0
 */

// dprint-ignore
/**
 * Form drafts the account agent may request.
 * @since 1.0.0
 * @category constants
 */
export const FORM_INSTRUCTION_FIELDS = {
  "agent": [
    "name"
  ],
  "agent.edit": [
    "name",
    "request"
  ],
  "box.resume": [
    "workspaceId",
    "branch"
  ],
  "box.suspend": [
    "workspaceId",
    "branch"
  ],
  "branch": [
    "name"
  ],
  "branch.add-to-stack": [
    "branch",
    "text",
    "title",
    "acceptance",
    "after",
    "before"
  ],
  "branch.archive": [
    "branch"
  ],
  "branch.fork": [
    "from",
    "name"
  ],
  "branch.rebase": [
    "branch",
    "conflict_change",
    "onto_revision"
  ],
  "branch.rebase-now": [
    "branch"
  ],
  "branches": [
    "repo"
  ],
  "browser.open": [
    "url"
  ],
  "change.ask": [
    "request"
  ],
  "change.open-pull": [
    "repo",
    "session"
  ],
  "change.resolve": [
    "changeId",
    "path"
  ],
  "convert": [
    "source",
    "idempotencyKey",
    "sourceLabel"
  ],
  "diff": [
    "subject",
    "branch",
    "path",
    "entry",
    "changeId",
    "rev",
    "from",
    "to",
    "seq"
  ],
  "file": [
    "path",
    "line",
    "column",
    "repo",
    "ref"
  ],
  "files": [
    "path",
    "repo"
  ],
  "findings.not-useful": [
    "changeId",
    "findingId"
  ],
  "findings.please-fix": [
    "changeId",
    "findingId"
  ],
  "flow": [
    "name"
  ],
  "flow.edit": [
    "name",
    "request"
  ],
  "flow.new": [
    "description",
    "repo"
  ],
  "flow.plan": [
    "name",
    "repo",
    "sourceCard",
    "against",
    "input"
  ],
  "flow.run": [
    "name",
    "repo",
    "sourceCard",
    "input"
  ],
  "flow.source": [
    "name"
  ],
  "flows": [
    "repo"
  ],
  "github": [
    "repo",
    "installationId"
  ],
  "guest.chat": [
    "text"
  ],
  "image.add": [
    "name"
  ],
  "issue": [
    "number"
  ],
  "issue.comment": [
    "number",
    "body"
  ],
  "issues.close": [
    "number",
    "repo",
    "source"
  ],
  "issues.comment": [
    "number",
    "text",
    "repo",
    "source"
  ],
  "issues.create": [
    "title",
    "repo",
    "kind",
    "source"
  ],
  "issues.list": [
    "filter",
    "kind",
    "view",
    "repo"
  ],
  "issues.reopen": [
    "number",
    "repo",
    "source"
  ],
  "issues.transition": [
    "number",
    "transition",
    "repo"
  ],
  "issues.view": [
    "number",
    "repo",
    "source"
  ],
  "merge": [
    "n",
    "reviewed_head_sha",
    "idempotencyKey"
  ],
  "pr": [
    "number",
    "repo"
  ],
  "review": [
    "number"
  ],
  "run": [
    "id"
  ],
  "run.inspect": [
    "id",
    "branch",
    "answer"
  ],
  "runs": [
    "runId",
    "repo",
    "sourceCard"
  ],
  "runs.events": [
    "sourceCard",
    "runId"
  ],
  "runs.list": [
    "status",
    "flow",
    "lineage",
    "by",
    "sourceCard",
    "repo"
  ],
  "runs.logs": [
    "sourceCard",
    "runId",
    "follow"
  ],
  "runs.open": [
    "sourceCard",
    "runId",
    "repo"
  ],
  "runs.rerun": [
    "sourceCard",
    "runId"
  ],
  "runs.resume": [
    "sourceCard",
    "runId"
  ],
  "search": [
    "query",
    "kinds"
  ],
  "search.secrets": [
    "query"
  ],
  "stack.move": [
    "n",
    "direction"
  ],
  "terminal": [
    "branch"
  ],
  "wiki.cloud": [
    "repo",
    "page"
  ],
  "wiki.cloud.delete": [
    "slug",
    "repo"
  ],
  "wiki.cloud.new": [
    "title"
  ],
  "wiki.cloud.open": [
    "slug",
    "repo"
  ],
  "wiki.cloud.rename": [
    "path"
  ],
  "wiki.create": [
    "repo"
  ],
  "wiki.delete": [
    "documentId",
    "owner",
    "repo",
    "visibility"
  ],
  "wiki.edit": [
    "documentId",
    "body"
  ],
  "wiki.history": [
    "slug"
  ],
  "wiki.page": [
    "name",
    "revision"
  ],
  "wiki.save": [
    "name"
  ],
  "wiki.sync": [
    "documentId"
  ]
} as const

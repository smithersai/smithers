// Only fixed descriptions reach the UI. Never echo response bodies, paths or URLs.
export class WorkspaceError extends Error {}

export function retryTime(headers, now = Date.now()) {
  const delay = headers.get("retry-after")
  const reset = headers.get("x-ratelimit-reset")
  const retry = /^\d+$/.test(delay) ? now + Number(delay) * 1000 : Date.parse(delay)
  const epoch = headers.get("x-ratelimit-remaining") === "0" ? Number(reset) * 1000 : 0
  const time = Math.max(retry || 0, epoch || 0)
  if (time <= now || !Number.isFinite(new Date(time).valueOf())) return ""
  return new Date(time).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric",
    minute: "2-digit", second: "2-digit", timeZoneName: "short" })
}

export function failure(response, data, file) {
  const { status, headers } = response
  const scope = file ? "this file" : "this public repository"
  const local = file ? "Your edits remain in this tab." : "You can also choose a local folder."
  const limited = status === 429 || (status === 403 && (headers.get("x-ratelimit-remaining") === "0" ||
    headers.has("retry-after") || /rate limit/i.test(data?.message)))
  if (limited) {
    const time = retryTime(headers)
    return "GitHub’s request limit stopped loading " + scope + ". " +
      (time ? "Try again after " + time + "." : "Wait at least a minute before retrying.") + " " + local
  }
  if (status === 404) return file
    ? "GitHub couldn’t find this file or it isn’t public. Check access before retrying. " + local
    : "GitHub couldn’t open this repository. Check the owner and name and make sure it’s public. " + local
  if (status === 401 || status === 403 || status === 451) {
    return "GitHub denied access to " + scope + ". Check that it’s publicly accessible. " + local
  }
  if (status === 409 && !file && /empty/i.test(data?.message)) {
    return "GitHub reports an empty repository. Try a repository with files or choose a local folder."
  }
  if (status >= 500) return "GitHub had a problem loading " + scope + ". Try again later. " + local
  return "GitHub couldn’t load " + scope + ". Check public access and try again. " + local
}

export async function github(path, signal, file = false) {
  let response, data
  const deadline = AbortSignal.timeout(20000)
  const reason = file ? "Your edits remain in this tab." : "You can also choose a local folder."
  try {
    response = await fetch("https://api.github.com/repos/" + path, {
      credentials: "omit", referrerPolicy: "no-referrer", signal: AbortSignal.any([signal, deadline])
    })
    data = await response.json()
  } catch (error) {
    if (!response || response.ok) {
      const problem = deadline.aborted ? "GitHub took too long to respond. Try again." :
        error instanceof SyntaxError ? "GitHub returned an unreadable response. Try again later." :
        "Couldn’t reach GitHub. Check your connection and try again."
      throw new WorkspaceError(problem + " " + reason)
    }
  }
  if (!response.ok) throw new WorkspaceError(failure(response, data, file))
  return data
}

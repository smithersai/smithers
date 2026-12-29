const REMOTE =
  /^(?:https?:\/\/(?:[^@/?#\s]+@)?|ssh:\/\/(?:[^@/\s]+@)?|git:\/\/|(?:[^@/:\s]+@)?)github\.com(?::\d+\/|[:/])([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i

/**
 * The `owner/name` a GitHub remote URL names, or `""` for any other host.
 *
 * Only the two names are kept, so credentials written into a remote URL never
 * reach a walkthrough.
 *
 * @since 1.0.0
 * @category constructors
 */
export function githubRepository(remoteUrl: string): string {
  const match = REMOTE.exec(remoteUrl)
  if (match === null || /^\.+$/.test(match[1]!) || /^\.+$/.test(match[2]!)) return ""
  return `${match[1]}/${match[2]}`
}

/**
 * Where a commit's files are read on GitHub: `/<path>` completes the address.
 *
 * @since 1.0.0
 * @category constructors
 */
export function githubFilesUrl(repository: string, commit: string): string {
  return repository === "" || commit === "" ? "" : `https://github.com/${repository}/blob/${commit}`
}

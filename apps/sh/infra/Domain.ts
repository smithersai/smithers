/** Domain property builder for the `smithers-sh` Worker, shared with the repository hostname inventory test. */
export const shWorkerDomain = (
  name: string,
  redirects: ReadonlyArray<string>,
): string | { readonly name: string; readonly redirects: ReadonlyArray<string> } =>
  redirects.length > 0 ? { name, redirects } : name

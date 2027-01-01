// The release being built may not be published. Use the verified public
// installation pin for the static site and the dynamic status Worker alike.
import project from "../../../../apps/site/src/data/project.json" with { type: "json" }

/**
 * The first published smithers-ci release whose executable has the `attach`
 * verb. Keep it `null` until that release is on npm: the site, the status page
 * and the monitor then advertise the read-only `inventory` command the pinned
 * release does run, never a command it would reject.
 */
export const attachRelease: string | null = null

const parts = (version: string) => {
  const [core, pre] = version.split("-rc.")
  return [...core!.split(".").map(Number), pre === undefined ? Infinity : Number(pre)]
}

/** Whether `version` is `since` or a later release, counting `-rc.N` before the final release. */
export function atLeast(version: string, since: string) {
  const [a, b] = [parts(version), parts(since)]
  const i = a.findIndex((n, j) => n !== b[j])
  return i === -1 || a[i]! > b[i]!
}

/** The one command every public surface shows for a pinned release. */
export function releaseCommand(version: string, since: string | null = attachRelease) {
  const verb = since !== null && atLeast(version, since) ? "attach" as const : "inventory" as const
  return { version, verb, command: "npx --yes smithers-ci@" + version + " " + verb }
}

// Validate when a caller asks for the pin. A malformed pin must not stop the
// observer from checking other services or delivering existing alerts.
export function previewRelease() {
  const version = project.install.cli.match(/^npm install -g @smthrs\/cli@(\d+\.\d+\.\d+(?:-rc\.\d+)?)$/)?.[1]
  if (!version) throw new Error("Expected a pinned public CLI version")
  return releaseCommand(version)
}

/**
 * Which smithers.sh paths this build answers, and where its `_redirects` sends them.
 *
 * The docs site has no hostname of its own: `apps/mvp` routes `DOCS_SITE_PATHS` to it and answers every other path
 * itself. A page or a redirect outside those paths is built and never requested. Every script that reads `_redirects`
 * reads it here, so each one matches a rule the way Cloudflare does.
 */
import { DOCS_SITE } from "../../mvp/src/pwa.ts"

/** The only origin the site's gates answer for. */
export const ORIGIN = "https://smithers.sh"

/**
 * The app's own pages that docs and packages link. The app answers them, so the build has no file for one. Tests hold
 * each to the app's declaration of it.
 */
export const APP_ROUTES = Object.freeze(["/", "/app", "/app/bugs/report", "/host", "/open-source"])

/** Whether production asks the docs site for `pathname`, rather than the app. */
export const isDocsPath = (pathname) => DOCS_SITE.test(pathname)

/** `text` with its percent escapes read, or undefined when an escape is malformed. */
export const decoded = (text) => {
  try {
    return decodeURIComponent(text)
  } catch {
    return undefined
  }
}

/**
 * The rules of one `_redirects` file, in file order.
 *
 * Every rule is a literal path. A splat or placeholder fails here rather than being skipped: no gate checks where one
 * leads, and Cloudflare counts each rule from the first one onward against a limit of 100.
 * https://developers.cloudflare.com/workers/static-assets/redirects/
 *
 * @param {string} text
 * @returns {ReadonlyArray<{ source: string, destination: string, line: number }>}
 */
export const readRedirects = (text) => {
  const rules = text.split("\n").flatMap((content, index) => {
    const rule = content.trim()
    if (rule === "" || rule.startsWith("#")) return []
    const [source, destination = "", status = "302", extra] = rule.split(/\s+/)
    const destinationPath = destination.replace(/^https:\/\/[a-z0-9.-]+(?=\/)/i, "")
    if (
      !/^\/(?!\/)[^*:?#]*$/.test(source) || decoded(source) === undefined ||
      !/^\/(?!\/)[^*:]*$/.test(destinationPath) || !["301", "302", "303", "307", "308"].includes(status) ||
      extra !== undefined
    ) {
      throw new Error(`_redirects:${index + 1}: unsupported redirect: ${rule}`)
    }
    return [{ source, destination, line: index + 1 }]
  })
  if (rules.length > 2000) throw new Error(`_redirects: ${rules.length} rules exceed Cloudflare's 2,000 limit`)
  return rules
}

/**
 * Where the first rule for `pathname` sends it, or undefined when no rule answers. Cloudflare compares the whole path,
 * so a rule for `/old` does not answer `/old/`.
 *
 * @param {ReadonlyArray<{ source: string, destination: string }>} rules
 * @param {string} pathname
 * @returns {URL | undefined}
 */
export const redirectOf = (rules, pathname) => {
  const rule = rules.find((candidate) => candidate.source === pathname)
  return rule === undefined ? undefined : new URL(rule.destination, ORIGIN)
}

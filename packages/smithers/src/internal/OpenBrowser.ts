/** The program that opens a sign-in page in the person's browser.
 * @since 1.0.0
 */

/**
 * The command that opens `url`: `$BROWSER` when set, else the platform's own
 * opener. None of them is a shell. An authorize URL holds `&`, which `cmd`
 * reads as the start of another command.
 *
 * @private
 * @since 1.0.0
 */
export const browserCommand = (
  url: string,
  environment: Readonly<Record<string, string | undefined>>,
  platform: string
): { readonly command: string; readonly args: Array<string> } => {
  const chosen = environment["BROWSER"]
  if (chosen) return { command: chosen, args: [url] }
  if (platform === "win32") return { command: "rundll32", args: ["url.dll,FileProtocolHandler", url] }
  return { command: platform === "darwin" ? "open" : "xdg-open", args: [url] }
}

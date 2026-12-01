/** What replaces a credential in terminal output. */
export const REDACTED_CREDENTIAL = "[redacted credential]"

/** A Layer 1 hub bearer token: `sh1.<base64url payload>.<base64url hmac>` (`citc/Auth.ts`). */
const HUB_TOKEN = /sh1\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g

/**
 * A smithers.sh session or MCP / CLI bearer token: `<base64url JSON payload>.<base64url hmac>`
 * (`Auth.ts`). A JSON object's base64url always starts `eyJ`, so this also covers a JWT.
 */
const SIGNED_JSON_TOKEN = /eyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g

/**
 * Removes bearer credentials from text bound for a terminal, its scrollback or an exec response.
 *
 * A sandbox's output reaches every viewer attached to it and anything that reads its screen, so a
 * command that prints its environment or process list must not hand them a credential. `known`
 * values are removed exactly; credential-shaped text is removed by pattern, which also covers a
 * token minted for an earlier command. It can't stop a driver who encodes a value before printing it.
 */
export const redactCredentials = (text: string, known: ReadonlyArray<string> = []): string => {
  let out = text
  for (const value of known) {
    if (value.length > 0) out = out.split(value).join(REDACTED_CREDENTIAL)
  }
  return out.replace(HUB_TOKEN, REDACTED_CREDENTIAL).replace(SIGNED_JSON_TOKEN, REDACTED_CREDENTIAL)
}

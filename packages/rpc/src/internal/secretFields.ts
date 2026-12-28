/**
 * Which field names say that their value is a secret. One list for the model record's `extraBody`, which refuses
 * them, and for recorded cards, which drop them.
 * @since 1.0.0
 */

const secretName =
  /api[-_]?key|secret|password|passwd|passphrase|authorization|bearer|access[-_]?token|(?:auth|refresh|session)[-_]?token(?!s|iz)|private[-_]?key|cookie|jwt/i

// A `_token` that names a tokenizer's own marker, such as `eos_token`, or a unit, such as `cost_per_token`.
const vocabulary = new Set(["bos", "cls", "end", "eos", "mask", "pad", "per", "sep", "start", "stop", "unk"])

const wordsOf = (name: string): Array<string> =>
  name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/)

/**
 * Whether a field's name says its value is a secret: `apiKey`, `refresh_token`, `private_key`. A count or a
 * tokenizer setting, such as `max_tokens` or `eos_token`, is not one.
 * @since 1.0.0
 * @category guards
 */
export const isSecretField = (name: string): boolean => {
  if (secretName.test(name)) return true
  const words = wordsOf(name)
  const last = words.at(-1)
  return last === "pwd" || (last === "token" && !vocabulary.has(words.at(-2) ?? ""))
}

/**
 * Whether a field names a secret rather than holding one, such as `secretName`.
 * @since 1.0.0
 * @category guards
 */
export const isSecretReference = (name: string): boolean => /^(?:names?|ids?)$/.test(wordsOf(name).at(-1)!)

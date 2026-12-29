import { exportJWK, generateKeyPair, SignJWT } from "jose"
import { issuer, resource } from "./oauth.mjs"

export async function credentials() {
  const { privateKey, publicKey } = await generateKeyPair("RS256")
  const key = { ...await exportJWK(publicKey), alg: "RS256", kid: "fixture" }
  const issue = (claims = {}) => new SignJWT({
    sub: "user_fixture", sid: "consent", client_id: "client_fixture", aud: resource, iss: issuer,
    iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 300, ...claims
  }).setProtectedHeader({ alg: "RS256", kid: "fixture" }).setJti(crypto.randomUUID()).sign(privateKey)
  return { key, issue }
}

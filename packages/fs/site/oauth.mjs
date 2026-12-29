import { createRemoteJWKSet, jwtVerify } from "jose"

// Only Grove's WorkOS Connect resource can authorize this Worker. Never derive
// the issuer or key URL from a request, Host header or unverified claim.
export const resource = "https://grovefs.org/mcp"
export const issuer = "https://sprightly-hotel-61.authkit.app"
export const metadataPath = "/.well-known/oauth-protected-resource/mcp"
export const metadata = {
  resource,
  authorization_servers: [issuer],
  bearer_methods_supported: ["header"],
  scopes_supported: ["openid", "offline_access"],
  resource_name: "Grove",
  resource_documentation: "https://grovefs.org/docs/mcp/"
}
export function challenge(invalid) {
  const url = new URL(metadataPath, resource)
  return Response.json({ error: invalid ? "invalid_token" : "unauthorized" }, {
    status: 401, headers: {
      "WWW-Authenticate": 'Bearer resource_metadata="' + url + '"' + (invalid ? ', error="invalid_token"' : ""),
      "Cache-Control": "no-store"
    }
  })
}

const keys = createRemoteJWKSet(new URL("/oauth2/jwks", issuer))
export async function grant(token, keySet = keys) {
  const { payload } = await jwtVerify(token, keySet, {
    issuer, audience: resource, algorithms: ["RS256"],
    requiredClaims: ["exp", "iat", "sub", "client_id", "sid"]
  })
  if (payload.sub_profile === "ai_agent" || !payload.sub?.startsWith("user_") ||
      ![payload.sid, payload.client_id].every(s => typeof s === "string" && s.length)) {
    throw new Error("Expected a user authorization")
  }
  // Bind approval to this user, OAuth client and consent across token refreshes.
  // No raw identity or OAuth credentials are sent to the Durable Object.
  const data = JSON.stringify([issuer, payload.sub, payload.client_id, payload.sid, payload.org_id])
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(data))
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
}

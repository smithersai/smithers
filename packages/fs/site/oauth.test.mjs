import assert from "node:assert/strict"
import { before, test } from "node:test"
import { createLocalJWKSet } from "jose"
import { challenge, grant, issuer, metadata, metadataPath, resource } from "./oauth.mjs"
import { credentials } from "./issuer.fixture.mjs"

let issue, keys
before(async () => {
  const fixture = await credentials()
  issue = fixture.issue
  keys = createLocalJWKSet({ keys: [fixture.key] })
})

test("a client discovers exactly Grove's resource and its production WorkOS issuer", async () => {
  assert.equal(resource, "https://grovefs.org/mcp")
  assert.equal(issuer, "https://sprightly-hotel-61.authkit.app")
  assert.equal(metadata.resource, resource)
  assert.deepEqual(metadata.authorization_servers, [issuer])
  assert.deepEqual(metadata.bearer_methods_supported, ["header"])
  assert.deepEqual(metadata.scopes_supported, ["openid", "offline_access"])
  assert.equal(metadata.resource_documentation, "https://grovefs.org/docs/mcp/")
  assert.equal(metadataPath, "/.well-known/oauth-protected-resource/mcp")
  for (const invalid of [false, true]) {
    const response = challenge(invalid)
    assert.equal(response.status, 401)
    assert.equal(response.headers.get("Cache-Control"), "no-store")
    assert.equal(response.headers.get("WWW-Authenticate"),
      'Bearer resource_metadata="https://grovefs.org' + metadataPath + '"' + (invalid ? ', error="invalid_token"' : ""))
    assert.deepEqual(await response.json(), { error: invalid ? "invalid_token" : "unauthorized" })
  }
})

test("access token refresh preserves approval only inside one user, client, organization and consent", async () => {
  const ids = new Set()
  for (const sub of ["user_alice", "user_bob"]) for (const client_id of ["editor", "terminal"]) {
    for (const sid of ["first", "second"]) for (const org_id of [undefined, "team-a", "team-b"]) {
      const claims = { sub, client_id, sid, org_id }
      const first = await grant(await issue(claims), keys)
      const renewed = await grant(await issue(claims), keys)
      assert.equal(renewed, first)
      assert.equal(Buffer.from(first, "base64").length, 32)
      ids.add(first)
    }
  }
  assert.equal(ids.size, 24)
})

test("a valid signature is insufficient without the required user and consent claims", async () => {
  for (const claim of ["iat", "exp", "iss", "aud", "sub", "client_id", "sid"]) {
    await assert.rejects(grant(await issue({ [claim]: undefined }), keys), { code: "ERR_JWT_CLAIM_VALIDATION_FAILED" })
  }
  for (const patch of [{ sub: "service_account" }, { sub_profile: "ai_agent" }, { sid: 9 },
    { sid: "" }, { client_id: [] }, { client_id: "" }]) {
    await assert.rejects(grant(await issue(patch), keys), /Expected a user authorization/)
  }
  for (const patch of [{ iss: "https://example.org" }, { aud: resource + "/other" }]) {
    await assert.rejects(grant(await issue(patch), keys), { code: "ERR_JWT_CLAIM_VALIDATION_FAILED" })
  }
  await assert.rejects(grant(await issue({ exp: 1 }), keys), { code: "ERR_JWT_EXPIRED" })
})

test("malformed tokens and credentials from a different signing key are rejected", async () => {
  await assert.rejects(grant("not-a-token"), { code: "ERR_JWS_INVALID" })
  const separate = await credentials()
  await assert.rejects(grant(await separate.issue(), keys), { code: "ERR_JWS_SIGNATURE_VERIFICATION_FAILED" })
})

import { Router } from "@effect/ui"
import { HtmlLocator, HtmlPlay } from "@effect/ui/html/testing"
import { TestHost } from "@effect/ui/testing"
import { Effect, Layer, Redacted } from "effect"
import { describe, expect, it } from "vitest"
import { HubClient, makeFetchHubClient } from "../src/client/HubClient.ts"
import { Clipboard, ClipboardError, PairingCredential } from "../src/client/PairingCredential.ts"
import { App, AppCommandsLayer } from "../src/ui/App.ts"
import { AppRoute } from "../src/ui/routes.ts"
import { signUserToken } from "../worker/Auth.ts"
import { auth, makeSyntheticHub, syntheticUser } from "../test/CredentialTestHub.ts"

const visibleStrings = (node: TestHost.TestNode): ReadonlyArray<string> => {
  if (node._tag === "Text") return [node.text]
  const attrs = "attributes" in node && node.attributes ? Object.values(node.attributes) : []
  const props =
    "properties" in node && node.properties
      ? Object.values(node.properties).filter((v): v is string => typeof v === "string")
      : []
  const children = "children" in node && node.children ? node.children.flatMap(visibleStrings) : []
  return [...attrs, ...props, ...children]
}

const expectCredentialHidden = (
  root: { readonly container: TestHost.TestNode; readonly model: () => unknown; readonly log: () => ReadonlyArray<any> },
  credential: string,
) => {
  const shaped = /sh1\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}|eyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/
  const everything = [
    ...visibleStrings(root.container),
    JSON.stringify(root.model()),
    TestHost.formatLog(root.log()),
  ]
  for (const s of everything) {
    expect(s.includes(credential), "credential text leaked into DOM/model/log").toBe(false)
    expect(shaped.test(s), "credential-shaped string leaked into DOM/model/log").toBe(false)
  }
}

const makeClipboard = (opts?: { refuse?: boolean }) => {
  const copied: Array<string> = []
  const layer = Layer.succeed(Clipboard, {
    writeText: (text) =>
      opts?.refuse
        ? Effect.fail(new ClipboardError({ message: "Copy failed. Allow clipboard access and retry." }))
        : Effect.sync(() => {
            copied.push(Redacted.value(text))
          }),
  })
  return { copied, layer }
}

const openApp = (
  synthetic: ReturnType<typeof makeSyntheticHub>,
  clipboard: ReturnType<typeof makeClipboard>,
) =>
  Effect.gen(function* () {
    const token = yield* signUserToken(syntheticUser, auth.sessionSecret)
    const client = makeFetchHubClient({
      baseUrl: "http://smithers.test",
      token,
      fetchImpl: synthetic.fetchImpl,
    })
    const layers = AppCommandsLayer.pipe(
      Layer.provideMerge(Layer.succeed(HubClient, client)),
      Layer.provideMerge(clipboard.layer),
      Layer.provideMerge(Router.memory({ routes: AppRoute, url: "/app" })),
      Layer.provideMerge(TestHost.layer()),
    )
    return { layers }
  })

describe("credential visibility, redaction, and request hardening", () => {
  it("never renders the MCP / CLI bearer credential in DOM, model, or logs while Copy token/command copy it", async () => {
    const synthetic = makeSyntheticHub()
    const clipboard = makeClipboard()
    const { layers } = await Effect.runPromise(openApp(synthetic, clipboard))

    await Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
      yield* play.click(HtmlLocator.role("button", { name: "MCP / CLI" }))

      expect(synthetic.minted).toHaveLength(1)
      const credential = synthetic.minted[0]!
      expectCredentialHidden(play.root, credential)
      expect(play.root.text()).toContain("MCP: http://smithers.test/api/mcp")
      expect(play.root.text()).toContain("CLI: smithers-sh attach --url http://smithers.test")

      yield* play.click(HtmlLocator.role("button", { name: "Copy token" }))
      expect(clipboard.copied[0]).toBe(credential)
      yield* play.expect(HtmlLocator.role("button", { name: "Copied token" })).toExist()

      yield* play.click(HtmlLocator.role("button", { name: "Copy command" }))
      expect(clipboard.copied[1]).toBe(
        `SMITHERS_TOKEN=${credential} smithers-sh attach --url http://smithers.test`,
      )
      yield* play.expect(HtmlLocator.role("button", { name: "Copied command" })).toExist()
      yield* play.expect(HtmlLocator.role("button", { name: "Copy token" })).toExist()

      expect(synthetic.minted).toHaveLength(1)
      expectCredentialHidden(play.root, credential)

      const paired = yield* makeFetchHubClient({
        baseUrl: "http://smithers.test",
        token: clipboard.copied[0]!,
        fetchImpl: synthetic.fetchImpl,
      }).session()
      expect(paired.authenticated).toBe(true)
      expect(paired.user?.login).toBe(syntheticUser.login)
    }).pipe(Effect.scoped, Effect.provide(layers), Effect.runPromise)
  })

  it("reports clipboard refusal without revealing the credential", async () => {
    const synthetic = makeSyntheticHub()
    const clipboard = makeClipboard({ refuse: true })
    const { layers } = await Effect.runPromise(openApp(synthetic, clipboard))

    await Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
      yield* play.click(HtmlLocator.role("button", { name: "MCP / CLI" }))
      yield* play.click(HtmlLocator.role("button", { name: "Copy token" }))

      expect(play.root.text()).toContain("Copy failed. Allow clipboard access and retry.")
      yield* play.expect(HtmlLocator.role("button", { name: "Copied token" })).toBeAbsent()
      expectCredentialHidden(play.root, synthetic.minted[0]!)
    }).pipe(Effect.scoped, Effect.provide(layers), Effect.runPromise)
  })

  it("never reuses a held pairing credential after switching userId", async () => {
    let calls = 0
    const clipboard = makeClipboard()
    const fakeHub = Layer.succeed(HubClient, {
      mintToken: () =>
        Effect.sync(() => {
          calls += 1
          return {
            token: `eyJuser${calls}PayloadPlaceholder123456.sigPlaceholder123456`,
            mcpUrl: "http://smithers.test/api/mcp",
            cliAttachExample: "SMITHERS_TOKEN=<token> smithers-sh attach --url http://smithers.test",
          }
        }),
    } as unknown as typeof HubClient.Service)

    await Effect.gen(function* () {
      const pairing = yield* PairingCredential
      yield* pairing.mint("user-a")
      yield* pairing.copy("user-a", "token")
      expect(calls).toBe(1)
      expect(clipboard.copied[0]).toContain("user1")

      // Switching user must mint fresh instead of returning user-a's cached credential.
      yield* pairing.copy("user-b", "token")
      expect(calls).toBe(2)
      expect(clipboard.copied[1]).toContain("user2")
      expect(clipboard.copied[1]).not.toBe(clipboard.copied[0])
    }).pipe(
      Effect.provide(PairingCredential.layer.pipe(Layer.provide(Layer.merge(fakeHub, clipboard.layer)))),
      Effect.runPromise,
    )
  })

  it("shows no credential and mints none while signed out", async () => {
    const synthetic = makeSyntheticHub()
    const clipboard = makeClipboard()
    const anonymous = makeFetchHubClient({
      baseUrl: "http://smithers.test",
      fetchImpl: synthetic.fetchImpl,
    })
    const layers = AppCommandsLayer.pipe(
      Layer.provideMerge(Layer.succeed(HubClient, anonymous)),
      Layer.provideMerge(clipboard.layer),
      Layer.provideMerge(Router.memory({ routes: AppRoute, url: "/app" })),
      Layer.provideMerge(TestHost.layer()),
    )

    await Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
      expect(play.root.text()).toContain("Sign in with GitHub to open a terminal sandbox.")
      yield* play.expect(HtmlLocator.role("button", { name: "MCP / CLI" })).toBeAbsent()
      expectCredentialHidden(play.root, "unused")
      expect(synthetic.minted).toEqual([])
      expect(clipboard.copied).toEqual([])
    }).pipe(Effect.scoped, Effect.provide(layers), Effect.runPromise)
  })
})

import { codexEnvironment } from "@smthrs/cli/Agents"
import * as NodeControl from "@smthrs/cli/NodeControl"
import * as KernelHttpClient from "@smthrs/kernel/HttpClient"
import * as RequestExecutor from "@smthrs/model/RequestExecutor"
import { describe, expect, test } from "bun:test"
import { Effect, Layer, Redacted } from "effect"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { inspect } from "node:util"
import * as Models from "../src/models.ts"

const detect = (...args: Parameters<typeof Models.detect>) => Effect.runPromise(Models.detect(...args))

/** Claude Code signs its own requests, so resolving its seat never reaches the executor. */
const unusedExecutor = {} as RequestExecutor.RequestExecutor

describe("seatOf", () => {
  const available: ReadonlyArray<Models.Model> = [{ seat: "test:worker", label: "Test", provider: "Test" }]
  test.each(
    [
      ["sol", "openai:gpt-6.1-sol"],
      ["luna", Models.delegateModels.luna],
      // A Claude alias stays an alias: the seat resolver runs it on a key or on Claude Code.
      ["opus", "opus"],
      ["fable", "fable"],
      [" Sonnet ", "sonnet"],
      ["qwen", Models.delegateModels.cerebras],
      [" Sol ", "openai:gpt-6.1-sol"],
      ["openai:gpt-6-sol", "openai:gpt-6-sol"],
      ["anthropic:claude-opus-5-5", "anthropic:claude-opus-5-5"],
      ["cerebras:gpt-oss-120b", "cerebras:gpt-oss-120b"],
      ["test:other", "test:other"],
      ["gpt-9", undefined],
      ["nowhere:model", undefined],
      ["openai:", undefined],
      ["", undefined]
    ] as const
  )("%p resolves to %p", (declared, seat) => {
    expect(Models.seatOf(declared, available)).toBe(seat)
  })
})

describe("portableSeat", () => {
  const model = (seat: string, provider: string): Models.Model => ({ seat, label: seat, provider })
  const chatgpt = [model("openai:gpt-6.1-sol", "Codex subscription")]
  const proxy = [{ ...model("openai:gpt-6.1-sol", "Codex subscription"), proxied: true }]
  const openaiKey = [model("openai:gpt-6.1-sol", "OpenAI")]
  const claude = [model("claude-code:opus", "Claude Code")]
  const anthropicKey = [model("anthropic:claude-opus-5-5", "Anthropic")]
  const pool = [model("openai:gpt-6-luna", "Account pool")]
  const opus = Models.aliases.opus!

  test.each<[string, string, ReadonlyArray<Models.Model>, string | undefined]>([
    // A subscription never becomes a seat an API key could pay for.
    ["a ChatGPT login", "openai:gpt-6.1-sol", chatgpt, "codex:gpt-6.1-sol"],
    ["another model on that login", "openai:gpt-6-luna", chatgpt, "codex:gpt-6-luna"],
    ["an alias on that login", "sol", chatgpt, "codex:gpt-6.1-sol"],
    ["a Codex seat", "codex:sol", chatgpt, "codex:sol"],
    ["a Claude Code seat", "claude-code:opus", claude, "claude-code:opus"],
    ["a Claude alias with no key", "opus", claude, "claude-code:opus"],
    ["a Claude alias nothing shows a key for", " Opus ", [], "claude-code:opus"],
    // The pin goes; the kind of login stays, even beside a key.
    ["a pinned ChatGPT account", "sol@codex-work", openaiKey, "codex:gpt-6.1-sol"],
    ["a pinned OpenAI seat", "openai:gpt-6.1-sol@codex-default", openaiKey, "codex:gpt-6.1-sol"],
    ["a pinned Claude account", "opus@claude-work", anthropicKey, "claude-code:opus"],
    ["a pinned Claude Code seat", "claude-code:opus@claude-work", claude, "claude-code:opus"],
    // A seat that names the local login keeps it, even beside a proxy.
    ["a pinned ChatGPT account beside a proxy", "sol@codex-work", proxy, "codex:gpt-6.1-sol"],
    ["a Codex seat beside a proxy", "codex:gpt-6.1-sol", proxy, "codex:gpt-6.1-sol"],
    // A key-backed chat stays on its provider.
    ["an OpenAI key", "openai:gpt-6.1-sol", openaiKey, "openai:gpt-6.1-sol"],
    ["an Anthropic key", opus, anthropicKey, opus],
    ["a Claude alias on a key", "opus", anthropicKey, opus],
    ["a compatible provider", Models.delegateModels.cerebras, [], Models.delegateModels.cerebras],
    ["a gateway", "openrouter:openai/gpt-6-sol", [], "openrouter:openai/gpt-6-sol"],
    // Nothing a file can name.
    ["a pooled ChatGPT account", "openai:gpt-6-luna", pool, undefined],
    ["a proxied ChatGPT session", "openai:gpt-6.1-sol", proxy, undefined],
    ["an alias on a proxied ChatGPT session", "sol", proxy, undefined],
    ["a replay", "replay:/tmp/fix-add.jsonl", [], undefined],
    ["an unknown provider", "custom:chat", [], undefined],
    ["a bare model id", "claude-opus-5-5", [], undefined],
    ["a provider with no model", "openai:", [], undefined],
    ["the decision model", "jev", [], undefined]
  ])("%s: %s", (_name, seat, available, expected) => {
    expect(Models.portableSeat(seat, available)).toBe(expected)
  })

  const optedIn = { PATH: "", SMITHERS_OPENAI_AUTH: "chatgpt", OPENAI_API_KEY: "fixture-key" }
  const proxyUrl = "https://proxy.test/model"
  test.each<[string, Record<string, string>, string | undefined]>([
    ["names no model when the proxy serves ChatGPT", { ...optedIn, SMITHERS_MODEL_PROXY_URL: proxyUrl }, undefined],
    [
      "names no model when the proxy's allowlist includes ChatGPT",
      { ...optedIn, SMITHERS_MODEL_PROXY_URL: proxyUrl, SMITHERS_MODEL_PROXY_PROVIDERS: "anthropic, chatgpt" },
      undefined
    ],
    [
      "keeps the Codex login when the proxy leaves ChatGPT out",
      { ...optedIn, SMITHERS_MODEL_PROXY_URL: proxyUrl, SMITHERS_MODEL_PROXY_PROVIDERS: "anthropic" },
      "codex:gpt-6.1-sol"
    ],
    ["keeps the Codex login with no proxy", optedIn, "codex:gpt-6.1-sol"],
    [
      "keeps an API key on its provider beside a proxy",
      { PATH: "", OPENAI_API_KEY: "fixture-key", SMITHERS_MODEL_PROXY_URL: proxyUrl },
      "openai:gpt-6.1-sol"
    ]
  ])("%s", async (_name, environment, expected) => {
    const { defaultSeat, models } = await detect(environment)
    expect(defaultSeat).toBe("openai:gpt-6.1-sol")
    expect(Models.portableSeat(defaultSeat!, models)).toBe(expected)
  })
})

describe("default chat seat", () => {
  test("prefers Cerebras, then Sol, then another available provider", async () => {
    expect((await detect({ CEREBRAS_API_KEY: "test", OPENAI_API_KEY: "test" })).defaultSeat).toBe(
      Models.delegateModels.cerebras
    )
    expect((await detect({ OPENAI_API_KEY: "test", MOONSHOT_API_KEY: "test" })).defaultSeat).toBe(
      Models.delegateModels.sol
    )
    expect((await detect({ OPENAI_API_KEY: "test", SMITHERS_TUI_SEAT: "custom:chat" })).defaultSeat).toBe(
      "custom:chat"
    )
  })

  test("keeps Codex subscription seats behind explicit opt-in even when an API key is present", () => {
    const codexHome = mkdtempSync(join(tmpdir(), "tui-codex-"))
    try {
      writeFileSync(
        join(codexHome, "auth.json"),
        JSON.stringify({
          tokens: { access_token: "fixture-session", refresh_token: "fixture-refresh" }
        })
      )
      const environment = { CODEX_HOME: codexHome, OPENAI_API_KEY: "key" }
      const keyed = Models.detectWithoutClaude(environment)
      expect(keyed.environment.SMITHERS_OPENAI_AUTH).toBeUndefined()
      expect(keyed.models.filter((model) => model.seat.startsWith("openai:"))).toEqual(
        expect.arrayContaining([expect.objectContaining({ provider: "OpenAI" })])
      )
      expect(keyed.models.some((model) => model.provider === "Codex subscription")).toBe(false)

      const optedIn = Models.detectWithoutClaude({ ...environment, SMITHERS_OPENAI_AUTH: "chatgpt" })
      expect(optedIn.environment.SMITHERS_OPENAI_AUTH).toBe("chatgpt")
      expect(optedIn.models.filter((model) => model.seat.startsWith("openai:"))).toEqual(
        expect.arrayContaining([expect.objectContaining({ provider: "Codex subscription" })])
      )
      expect(optedIn.models.some((model) => model.provider === "OpenAI")).toBe(false)
    } finally {
      rmSync(codexHome, { recursive: true, force: true })
    }
  })
})

describe("account pool startup discovery", () => {
  const environment = {
    PATH: "",
    CODEX_HOME: "/nonexistent",
    SMITHERS_ACCOUNT_POOL_URL: "https://pool.test",
    SMITHERS_ACCOUNT_POOL_KEY: "fixture-key",
    SMITHERS_ACCOUNT_POOL_PROVIDERS: "chatgpt,anthropic"
  }
  const transport = (body: string, status = 200) => {
    const requests: string[] = []
    const client = HttpClient.make((request) =>
      Effect.sync(() => {
        requests.push(request.url)
        expect(request.headers.authorization).toBe("Bearer fixture-key")
        return HttpClientResponse.fromWeb(request, new Response(body, { status }))
      })
    )
    return {
      requests,
      layer: RequestExecutor.layer.pipe(Layer.provide(Layer.succeed(KernelHttpClient.HttpClient)(client)))
    }
  }

  test.each([
    { routes: ["chatgpt"], seat: "openai:gpt-6-luna" },
    { routes: ["anthropic"], seat: "anthropic:claude-sonnet-4-6" },
    { routes: ["anthropic", "chatgpt"], seat: "openai:gpt-6-luna" }
  ])("offers only a shared resolver default grounded in connected routes $routes", async ({ routes, seat }) => {
    const fixture = transport(JSON.stringify({ routes }))
    const available = await detect(environment, fixture.layer)
    expect(available.defaultSeat).toBe(seat)
    expect(available.workerSeat).toBe(seat)
    expect(available.models).toEqual([{ seat, label: expect.any(String), provider: "Account pool" }])
    expect(fixture.requests).toEqual(["https://pool.test/routes"])
    expect(available.environment).toEqual(environment)
  })

  test.each([
    { body: "not json", status: 200 },
    { body: "null", status: 200 },
    { body: JSON.stringify({ routes: [] }), status: 200 },
    { body: JSON.stringify({ routes: ["unknown"] }), status: 200 },
    { body: JSON.stringify({ routes: ["chatgpt"] }), status: 401 },
    { body: JSON.stringify({ routes: ["chatgpt"] }), status: 403 }
  ])("refuses failed or unusable discovery %j without inventing a model", async ({ body, status }) => {
    const fixture = transport(body, status)
    const available = await detect(environment, fixture.layer)
    expect(available.models).toEqual([])
    expect(available.defaultSeat).toBeUndefined()
    expect(available.workerSeat).toBeUndefined()
    expect(fixture.requests).toEqual(["https://pool.test/routes"])
  })

  test("unpermitted routes and incomplete credentials never produce an offered seat", async () => {
    const fixture = transport(JSON.stringify({ routes: ["chatgpt"] }))
    expect(
      (await detect({ ...environment, SMITHERS_ACCOUNT_POOL_PROVIDERS: "anthropic" }, fixture.layer)).models
    ).toEqual([])
    for (
      const missing of ["SMITHERS_ACCOUNT_POOL_URL", "SMITHERS_ACCOUNT_POOL_KEY", "SMITHERS_ACCOUNT_POOL_PROVIDERS"]
    ) {
      const before = fixture.requests.length
      expect((await detect({ ...environment, [missing]: "" }, fixture.layer)).models).toEqual([])
      expect(fixture.requests.length).toBe(before)
    }
  })

  test("keeps local credentials and explicit chat/worker overrides while adding a discovered pool seat", async () => {
    const fixture = transport(JSON.stringify({ routes: ["chatgpt"] }))
    const keyed = await detect({ ...environment, OPENAI_API_KEY: "local-key" }, fixture.layer)
    expect(keyed.defaultSeat).toBe(Models.delegateModels.sol)
    expect(keyed.models.map((model) => model.seat)).toEqual([Models.delegateModels.sol, "openai:gpt-6-luna"])
    const overridden = await detect({
      ...environment,
      SMITHERS_TUI_SEAT: "custom:chat",
      SMITHERS_TUI_WORKER_SEAT: "custom:worker"
    }, fixture.layer)
    expect(overridden.defaultSeat).toBe("custom:chat")
    expect(overridden.workerSeat).toBe("custom:worker")
    expect(overridden.models).toHaveLength(1)
  })
})

describe("routing", () => {
  const available: Models.Available = {
    models: [
      { seat: "openai:gpt-6-sol", label: "GPT-6 Sol", provider: "OpenAI" },
      { seat: "openai:gpt-6-sol", label: "GPT-6 Sol", provider: "OpenRouter" },
      { seat: "cerebras:qwen", label: "Qwen", provider: "Cerebras" },
      { seat: Models.delegateModels.cerebras, label: "Qwen 3.8", provider: "Cerebras" },
      { seat: "gemini:gemini-2.5-pro", label: "Gemini 2.5 Pro", provider: "Gemini" }
    ],
    defaultSeat: undefined,
    workerSeat: undefined,
    environment: {}
  }

  test("offers the routing graph's seats whose provider runs here", () => {
    const service = Models.routing(available, {}, true)!
    expect(Effect.runSync(service.candidates)).toEqual(["luna", "sol"])
  })

  test("offers the Claude seats on Claude Code as on an Anthropic key", () => {
    for (const seat of ["claude-code:opus", "anthropic:claude-opus-5-5"]) {
      const claude = { ...available, models: [{ seat, label: "Claude Opus 5.5", provider: "Claude" }] }
      expect(Effect.runSync(Models.routing(claude, {}, true)!.candidates)).toEqual(["opus", "fable", "sonnet"])
    }
  })

  test("routes nothing unjudged or when the operator named the worker seat", () => {
    expect(Models.routing(available, {}, false)).toBeUndefined()
    expect(Models.routing({ ...available, unjudged: true }, {}, true)).toBeUndefined()
    expect(Models.routing(available, { SMITHERS_TUI_WORKER_SEAT: "openai:gpt-6-sol" }, true)).toBeUndefined()
  })
})

describe("what a start marks unjudged", () => {
  const bare = { PATH: "", CODEX_HOME: "/nonexistent" }
  const answering = async (environment: NodeJS.ProcessEnv) =>
    Effect.runPromise(Models.answering(Models.detectWithoutClaude({ ...bare, ...environment }), Models.logins))

  test.each<[string, NodeJS.ProcessEnv, true | undefined]>([
    ["an OpenAI key", { OPENAI_API_KEY: "k" }, true],
    ["an Anthropic key", { ANTHROPIC_API_KEY: "k" }, true],
    ["a Cerebras key", { CEREBRAS_API_KEY: "k" }, true],
    ["an OpenAI key beside a gateway key", { OPENAI_API_KEY: "k", AI_GATEWAY_API_KEY: "k" }, undefined],
    ["an OpenRouter key", { OPENROUTER_API_KEY: "k" }, undefined]
  ])("%s", async (_name, environment, unjudged) => {
    const available = (await answering(environment))!
    expect(available.unjudged).toBe(unjudged)
    expect(Models.routing(available, available.environment, true) === undefined).toBe(unjudged === true)
    expect(available.workerSeat).toBeString()
  })

  test("a subscription judges", async () => {
    const models = [{ seat: "claude-code:opus", label: "Claude Opus 5.5", provider: "Claude Code" }]
    const claude = { models, defaultSeat: "claude-code:opus", workerSeat: "claude-code:opus", environment: bare }
    expect(await Effect.runPromise(Models.answering(claude, Models.logins))).toBe(claude)
  })
})

describe("a key typed for one session", () => {
  const key = "sk-synthetic-session-key"
  const typed = Redacted.make(key)

  test("resolves its provider's seats, and leaves every copy, print and serialization without it", async () => {
    for (
      const [variable, seat] of [
        ["OPENAI_API_KEY", "openai:gpt-6.1-sol"],
        ["ANTHROPIC_API_KEY", "anthropic:claude-opus-5-5"]
      ] as const
    ) {
      const given = { PATH: "", CODEX_HOME: "/nonexistent", [variable]: "" }
      const { environment } = await detect(Models.withSessionKey(given, variable, typed))
      expect(environment[variable]).toBe(key)
      const resolved = await Effect.runPromise(NodeControl.seatResolver(environment, unusedExecutor).resolve(seat))
      expect(resolved.id).toBe(seat)

      expect(Object.keys(environment)).not.toContain(variable)
      expect({ ...environment }).not.toHaveProperty(variable)
      expect(Object.keys(codexEnvironment(environment))).not.toContain(variable)
      expect(JSON.stringify(environment)).not.toContain(key)
      expect(inspect(environment, { showHidden: true })).not.toContain(key)
      expect(Bun.inspect(environment)).not.toContain(key)
      expect(given[variable]).toBe("")
    }
  })

  test("never reaches the Claude Code that detection runs", async () => {
    const directory = mkdtempSync(join(tmpdir(), "tui-claude-"))
    writeFileSync(
      join(directory, "claude"),
      `#!/bin/sh\n/usr/bin/env > "\${0%/*}/environment"\necho '{"loggedIn":false,"authMethod":"none"}'\n`,
      { mode: 0o755 }
    )
    try {
      const given = { PATH: directory, CODEX_HOME: "/nonexistent" }
      const available = await detect(Models.withSessionKey(given, "OPENAI_API_KEY", typed), undefined, true)
      expect(available.models.map((model) => model.provider)).toEqual(["OpenAI"])
      const seen = readFileSync(join(directory, "environment"), "utf8")
      expect(seen).toContain(`PATH=${directory}`)
      expect(seen).not.toContain(key)
      expect(seen).not.toContain("OPENAI_API_KEY")
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  const provider = (answer: Effect.Effect<Response>) => {
    const requests: Array<{ readonly url: string; readonly headers: Readonly<Record<string, string | undefined>> }> = []
    const client = HttpClient.make((request) => {
      requests.push({ url: request.url, headers: request.headers })
      return Effect.map(answer, (response) => HttpClientResponse.fromWeb(request, response))
    })
    return {
      requests,
      layer: RequestExecutor.layer.pipe(Layer.provide(Layer.succeed(KernelHttpClient.HttpClient)(client)))
    }
  }
  const status = (code: number) => provider(Effect.sync(() => new Response("{}", { status: code })))

  test.each([[200, false], [401, true], [403, false], [404, false], [429, false], [500, false]])(
    "a %d answer refuses the key: %p, after one request",
    async (code, refused) => {
      const { layer, requests } = status(code)
      const check = Models.keyCheck("OPENAI_API_KEY", {})!
      expect(await Effect.runPromise(Models.keyRefused("OPENAI_API_KEY", check, typed, layer))).toBe(refused)
      expect(requests).toHaveLength(1)
      expect(requests[0]!.url).toBe("https://api.openai.com/v1/models")
      expect(requests[0]!.headers.authorization).toBe(`Bearer ${key}`)
    }
  )

  test("Anthropic gets its own header, and no bearer", async () => {
    const { layer, requests } = status(200)
    const check = Models.keyCheck("ANTHROPIC_API_KEY", {})!
    expect(await Effect.runPromise(Models.keyRefused("ANTHROPIC_API_KEY", check, typed, layer))).toBe(false)
    expect(requests[0]!.url).toBe("https://api.anthropic.com/v1/models")
    expect(requests[0]!.headers).toMatchObject({ "x-api-key": key, "anthropic-version": "2023-06-01" })
    expect(requests[0]!.headers.authorization).toBeUndefined()
  })

  test("a provider that never answers does not refuse the key or hold the start", async () => {
    const { layer } = provider(Effect.never)
    const check = Models.keyCheck("OPENAI_API_KEY", {})!
    expect(await Effect.runPromise(Models.keyRefused("OPENAI_API_KEY", check, typed, layer))).toBe(false)
  }, 15_000)
})

describe("delegable", () => {
  test("names aliases and detected seats whose provider is reachable", async () => {
    const openai = [{ seat: "openai:gpt-6-sol", label: "GPT-6 Sol", provider: "OpenAI" }]
    expect(Models.delegable(openai)).not.toContain("cerebras")
    expect(Models.delegable(openai)).toContain("sol")
    expect(Models.delegable(openai)).toContain("openai:gpt-6-sol")
    expect(Models.delegable([{ seat: Models.delegateModels.cerebras, label: "Qwen 3.8", provider: "Cerebras" }]))
      .toEqual(["cerebras", "qwen", Models.delegateModels.cerebras])
    const claude = (await detect({ ANTHROPIC_API_KEY: "test" })).models
    expect(Models.delegable(claude)).toEqual(expect.arrayContaining(["opus", "sonnet", "fable"]))
    expect(Models.delegable(claude)).not.toContain("claude-code:opus")
    expect(Models.delegable([])).toEqual([])
  })
})

describe("Claude Code seats", () => {
  const claudeOnPath = (status: object) => {
    const directory = mkdtempSync(join(tmpdir(), "tui-claude-"))
    writeFileSync(join(directory, "claude"), `#!/bin/sh\necho '${JSON.stringify(status)}'\n`, { mode: 0o755 })
    return directory
  }

  test("offers claude-code seats for a Claude Code subscription, and Anthropic seats instead for a key", async () => {
    const directory = claudeOnPath({ loggedIn: true, authMethod: "claude.ai", subscriptionType: "max" })
    try {
      const claude = (models: ReadonlyArray<Models.Model>) =>
        models.filter((model) => model.seat.startsWith("claude-code:") || model.seat.startsWith("anthropic:"))
      expect(claude((await detect({ PATH: directory })).models)).toEqual([
        { seat: "claude-code:opus", label: "Claude Opus 5.5", provider: "Claude Code" },
        { seat: "claude-code:sonnet", label: "Claude Sonnet 5.5", provider: "Claude Code" },
        { seat: "claude-code:fable", label: "Claude Fable 5.1", provider: "Claude Code" }
      ])
      expect(Models.delegable((await detect({ PATH: directory })).models)).toEqual(expect.arrayContaining([
        "opus",
        "sonnet",
        "fable",
        "claude-code:opus",
        "claude-code:sonnet",
        "claude-code:fable"
      ]))
      const keyed = claude((await detect({ PATH: directory, ANTHROPIC_API_KEY: "k" })).models).map((model) =>
        model.seat
      )
      expect(keyed).toEqual(["anthropic:claude-opus-5-5", "anthropic:claude-sonnet-5-5", "anthropic:claude-fable-5-1"])
      expect(Models.seatOf("claude-code:opus", [])).toBe("claude-code:opus")
      expect(Models.labelOf("claude-code:fable", [])).toBe("Claude Fable 5.1")
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  test("runs an agent file's `model: opus` on Claude Code when no Anthropic key is set", async () => {
    const directory = claudeOnPath({ loggedIn: true, authMethod: "claude.ai", subscriptionType: "max" })
    try {
      const environment = { PATH: directory }
      const seat = Models.seatOf("opus", (await detect(environment)).models)!
      expect(seat).toBe("opus")
      // The Anthropic route would refuse without a key; Claude Code runs it.
      const resolved = await Effect.runPromise(NodeControl.seatResolver(environment, unusedExecutor).resolve(seat))
      expect([resolved.id, resolved.modelId]).toEqual(["opus", "claude-opus-5-5"])
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  test("uses the startup probe for a token-backed seat resolve", async () => {
    const directory = mkdtempSync(join(tmpdir(), "tui-claude-"))
    writeFileSync(
      join(directory, "claude"),
      `#!/bin/sh\necho probe >> "\${0%/*}/probes"\necho '{"loggedIn":true,"authMethod":"oauth_token"}'\n`,
      { mode: 0o755 }
    )
    try {
      const available = await detect({ PATH: directory, CLAUDE_CODE_OAUTH_TOKEN: "test-token" })
      await Effect.runPromise(NodeControl.seatResolver(available.environment, unusedExecutor).resolve("opus"))
      expect(readFileSync(join(directory, "probes"), "utf8")).toBe("probe\n")
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  test("offers none when Claude Code is signed out", async () => {
    const directory = claudeOnPath({ loggedIn: false, authMethod: "none" })
    try {
      expect((await detect({ PATH: directory })).models.filter((model) => model.provider === "Claude Code"))
        .toEqual([])
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
})

describe("seat aliases are own keys only", () => {
  test.each(["constructor", "__proto__", "toString", "hasOwnProperty"])(
    "%s is an unknown seat, not a prototype member",
    (name) => {
      expect(Models.seatOf(name, [])).toBeUndefined()
      expect(Models.delegateSeat(name)).toBe(name)
    }
  )
})

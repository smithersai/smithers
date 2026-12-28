/**
 * Discovery and prompt rendering for markdown-backed flows.
 *
 * Governing contract: `packages/smithers/agent/registry/docs/api.md`, published as
 * https://smithers.sh/docs/reference/api/registry.
 *
 * @since 0.1.0
 */

import * as Digest from "@smthrs/core/Digest"
import type * as CoreMarkdown from "@smthrs/core/Markdown"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import {
  BodyRefMarkdown,
  BudgetOnExceeded,
  deadlineMillis,
  type DiscoveryWarning,
  type EffectDeclaration,
  FlowBodyPrompt,
  type FlowBudget,
  FlowDescriptor,
  type FlowDescriptor as FlowDescriptorType,
  ModelSelection,
  Placement,
  type PromptInput,
  type Provenance,
  SandboxProvider,
  type SandboxSelection,
  SchemaRefMarkdownArgs,
  SchemaRefMarkdownOutput
} from "./Descriptor.ts"
import type { EffectProblem } from "./internal/Authority.ts"
import { narrowDelegation, projectEffects, unprojectableDelegation } from "./internal/Authority.ts"
import * as Frontmatter from "./internal/Frontmatter.ts"
import * as Names from "./internal/Names.ts"

/**
 * The fixed decoded input schema for markdown flows.
 *
 * @category schemas
 * @since 0.1.0
 */
export const Input = Schema.Struct({ args: Schema.String })

/**
 * The decoded input accepted by every markdown flow.
 *
 * @category models
 * @since 0.1.0
 */
export type Input = typeof Input.Type

/**
 * The fixed output schema for markdown flows.
 *
 * @category schemas
 * @since 0.1.0
 */
export const Output = Schema.String

/**
 * The prompt text returned by a markdown flow.
 *
 * @category models
 * @since 0.1.0
 */
export type Output = typeof Output.Type

/**
 * What a frontmatter `metadata` key that declares an input starts with. The
 * rest of the key is the input's name, and the value is its default:
 *
 * ```yaml
 * metadata:
 *   smithers.input.file: src/math.js
 *   smithers.input.check: npm test
 * ```
 *
 * A flow that declares inputs has every `[args.<name>]` in its body replaced by
 * that input's text. A flow that declares none is rendered as it always was.
 *
 * @category constants
 * @since 1.0.0
 */
export const inputKey = "smithers.input."

const inputName = /^[a-z][a-z0-9_-]{0,31}$/

/**
 * Whether an input may have this name. `args` is taken: it carries them all.
 *
 * @category predicates
 * @since 1.0.0
 */
export const isInputName = (name: string): boolean => name !== "args" && inputName.test(name)

/**
 * Where a body says an input's text goes.
 *
 * @category rendering
 * @since 1.0.0
 */
export const inputPlaceholder = (name: string): string => `[args.${name}]`

/** Every placeholder, whether or not its name is one a flow could declare. */
const placeholders = /\[args\.([^\]\s]*)\]/g

/** Reads the declared inputs, and the keys that meant to declare one and cannot. */
const declaredInputs = (fields: { readonly [key: string]: unknown }): {
  readonly inputs: ReadonlyArray<PromptInput>
  readonly malformed: ReadonlyArray<string>
} => {
  const { metadata } = fields
  const entries = typeof metadata === "object" && metadata !== null && !Array.isArray(metadata)
    ? Object.entries(metadata)
    : []
  const inputs: Array<PromptInput> = []
  const malformed: Array<string> = []
  for (const [key, value] of entries) {
    if (!key.startsWith(inputKey)) continue
    const name = key.slice(inputKey.length)
    if (isInputName(name) && typeof value === "string") inputs.push({ name, default: value })
    else malformed.push(key)
  }
  return { inputs, malformed }
}

/**
 * The inputs a discovered flow declares, in order, read from its frontmatter.
 *
 * @category getters
 * @since 1.0.0
 */
export const inputsOf = (
  descriptor: { readonly frontmatter: { readonly [key: string]: unknown } }
): ReadonlyArray<PromptInput> => declaredInputs(descriptor.frontmatter).inputs

/** Text by input name: how `args` carries more than one input. */
const InputValues = Schema.Record(Schema.String, Schema.String)
const decodeValues = Schema.decodeUnknownOption(InputValues)
const decodeArgs = Schema.decodeUnknownOption(Schema.fromJsonString(InputValues))

/**
 * Text by input name, when `args` carries it as a JSON object, or `undefined`
 * for any other text.
 *
 * @category conversions
 * @since 1.0.0
 */
export const readArgs = (args: string): Readonly<Record<string, string>> | undefined =>
  Option.getOrUndefined(decodeArgs(args))

/**
 * Writes text by input name as the one `args` string a markdown flow takes.
 *
 * @category conversions
 * @since 1.0.0
 */
export const writeArgs = (values: Readonly<Record<string, string>>): string => JSON.stringify(values)

/** What a launch gives by input name. `undefined` when it cannot be read as that. */
const givenTo = (
  inputs: ReadonlyArray<PromptInput>,
  input: unknown
): Readonly<Record<string, string>> | undefined => {
  const given = Option.getOrUndefined(decodeValues(input ?? {}))
  if (given === undefined || Object.keys(given).length !== 1 || !Object.hasOwn(given, "args")) return given
  const args = given.args!
  if (args.trim() === "") return {}
  return args.trimStart().startsWith("{") ? readArgs(args) : { [inputs[0]!.name]: args }
}

/**
 * Fills a body's placeholders with one launch's text, or says why it cannot.
 *
 * A body that declares no input is returned as it is. For one that does, the
 * launch gives text by input name, as the input object itself or as a JSON
 * object in `args`. Any other `args` text is the first input. An input that is
 * left out, or blank, has its default.
 *
 * The body is read once, so text that looks like a placeholder is never
 * replaced again, and nothing in it is evaluated. A refusal names the flow's
 * inputs and never repeats what the launch gave, which may be private.
 *
 * @category rendering
 * @since 1.0.0
 */
export const fillInputs = (body: FlowBodyPrompt, input: unknown): Result.Result<FlowBodyPrompt, string> => {
  const { baseDirectory, inputs = [], text } = body
  if (inputs.length === 0) return Result.succeed(body)
  const given = givenTo(inputs, input)
  if (given === undefined || !Object.keys(given).every((name) => inputs.some((declared) => declared.name === name))) {
    return Result.fail(
      `This flow's inputs are ${inputs.map(({ name }) => name).join(", ")}. Give them as text by name, such as ${
        writeArgs({ [inputs[0]!.name]: "text" })
      }`
    )
  }
  const values = new Map(inputs.map(({ default: usual, name }) => {
    const value = Object.hasOwn(given, name) ? given[name]! : ""
    return [name, value.trim() === "" ? usual : value]
  }))
  const undeclared = [...text.matchAll(placeholders)].find(([, name]) => !values.has(name!))
  return undeclared === undefined
    ? Result.succeed(
      new FlowBodyPrompt({ text: text.replace(placeholders, (_, name: string) => values.get(name)!), baseDirectory })
    )
    : Result.fail(`This flow's instructions say ${undeclared[0]}, an input it does not declare`)
}

/**
 * Parameters used to derive a descriptor from already-read markdown text.
 *
 * @category models
 * @since 0.1.0
 */
export interface FromMarkdownOptions {
  readonly text: string
  /** SHA-256 of the complete source when the supplied text is a metadata prefix. */
  readonly contentDigest?: string | undefined
  readonly path: string
  readonly baseDirectory: string
  readonly naming: "path" | "frontmatter"
  readonly name: Option.Option<string>
  readonly dirBasename: string
  readonly provenance: Provenance
  /**
   * What an omitted `capabilities` field grants: the wildcard (`"all"`, the
   * default) or nothing (`"none"`, which discovery passes for pack sources and
   * project skill libraries).
   */
  readonly undeclaredCapabilities?: "all" | "none" | undefined
}

/**
 * The longest description a descriptor carries, in code points: the Agent
 * Skills limit. The description enters the model's catalog on every turn, so
 * a longer one is cut here rather than shipped.
 *
 * @category constants
 * @since 1.0.0
 */
export const maximumDescriptionLength = 1024

/**
 * The metadata result of markdown flow discovery.
 *
 * @category models
 * @since 0.1.0
 */
export interface FromMarkdownResult {
  readonly descriptor: Option.Option<FlowDescriptorType>
  readonly warnings: ReadonlyArray<DiscoveryWarning>
}

/**
 * Derives a markdown flow descriptor without retaining the prompt body.
 *
 * @category constructors
 * @since 0.1.0
 */
export const fromMarkdown = (options: FromMarkdownOptions): FromMarkdownResult => {
  const parsed = Frontmatter.parse({ text: options.text, path: options.path })
  const warnings = [...parsed.warnings]
  const fields = parsed.fields
  const declaredDescription = fields.description
  const name = deriveName(options, fields, warnings)

  if (typeof declaredDescription !== "string" || declaredDescription.trim() === "") {
    warnings.push({
      code: "missing_description",
      path: options.path,
      name,
      message: "Markdown flows require a non-empty frontmatter description"
    })
    return { descriptor: Option.none(), warnings }
  }
  // Cut by code point, so the kept text never ends in half a surrogate pair.
  const codePoints = [...declaredDescription]
  const description = codePoints.length > maximumDescriptionLength
    ? codePoints.slice(0, maximumDescriptionLength).join("")
    : declaredDescription
  if (description !== declaredDescription) {
    warnings.push({
      code: "invalid_description",
      path: options.path,
      name,
      message:
        `Frontmatter description exceeds the ${maximumDescriptionLength}-character Agent Skills limit; it was truncated`
    })
  }

  validateStandardFields(fields, options.path, warnings)
  // Without its inputs, the flow would hand a model its raw placeholders.
  const { malformed } = declaredInputs(fields)
  if (malformed.length > 0) {
    warnings.push({
      code: "invalid_metadata",
      path: options.path,
      name,
      message: `Frontmatter metadata cannot declare ${malformed.join(", ")}; ` +
        `an input is ${inputKey}<name>, with a lowercase name other than args and its default as text; ` +
        "the flow is not discovered"
    })
    return { descriptor: Option.none(), warnings }
  }
  const flows = deriveFlows(fields, options.path, warnings)
  const delegation = flows.length === 0 ? undefined : unprojectableDelegation()
  const capabilities = deriveCapabilities(
    fields,
    delegation,
    options.undeclaredCapabilities ?? "all",
    options.path,
    warnings
  )
  if (capabilities === undefined) return { descriptor: Option.none(), warnings }
  const modelInvocable = deriveModelInvocable(fields, options.path, warnings)
  const effects = deriveEffects(fields, capabilities, options.path, warnings)
  const declaredPlacement = derivePlacement(fields, options.path, warnings)
  const sandbox = deriveSandbox(fields, options.path, warnings)
  if (sandbox === "refused") return { descriptor: Option.none(), warnings }
  // Selecting a sandbox is placing the flow in one.
  const placement = sandbox === undefined ? declaredPlacement : Option.some<Placement>("sandbox")
  const declaredBudget = deriveBudget(fields, options.path, warnings)
  if (
    fields.budget !== undefined && declaredBudget === undefined &&
    !warnings.some((item) => item.code === "invalid_budget")
  ) {
    warnings.push({
      code: "invalid_budget",
      path: options.path,
      message: "Frontmatter budget must declare at least one ceiling; flow refused"
    })
  }
  if (warnings.some((item) => item.code === "invalid_budget")) return { descriptor: Option.none(), warnings }
  const deadline = deriveDeadline(fields, options.path, warnings)
  if (fields.deadline !== undefined && deadline === undefined) return { descriptor: Option.none(), warnings }
  const budget = deadline === undefined ? declaredBudget : { ...declaredBudget, deadline }
  const selected: unknown = fields.model
  const validModels = Schema.is(ModelSelection)(selected) &&
    (typeof selected === "string" ? selected.trim() !== "" : selected.every((seat) => seat.trim() !== ""))
  if (Array.isArray(selected) && !validModels) {
    warnings.push({
      code: "invalid_model",
      path: options.path,
      name,
      message: "model must be a non-empty list of non-empty seat names"
    })
    return { descriptor: Option.none(), warnings }
  }
  // A blank or mapping seat falls back to the default seat, and says so: an
  // author who wrote a model expects to read back why it was not used.
  if (selected !== undefined && !validModels) {
    warnings.push({
      code: "invalid_model",
      path: options.path,
      name,
      message: "Ignoring model; expected a non-empty seat name or a list of them"
    })
  }
  const model = validModels ? Option.some(selected) : Option.none<ModelSelection>()
  warnUnsupportedSchema(fields, options.path, warnings)
  warnUnknownFields(fields, options.path, warnings)

  return {
    descriptor: Option.some(
      new FlowDescriptor({
        name,
        description,
        body: new BodyRefMarkdown({
          path: options.path,
          baseDirectory: options.baseDirectory,
          contentDigest: options.contentDigest ?? Digest.digest(options.text)
        }),
        input: new SchemaRefMarkdownArgs({}),
        output: new SchemaRefMarkdownOutput({}),
        model,
        flows,
        capabilities,
        effects,
        placement,
        ...(sandbox === undefined ? {} : { sandbox }),
        modelInvocable,
        ...(budget === undefined ? {} : { budget }),
        path: options.path,
        frontmatter: fields,
        provenance: options.provenance
      })
    ),
    warnings
  }
}

/**
 * Loads a markdown prompt body after discovery, removing only leading
 * frontmatter and keeping the inputs it declares.
 *
 * @category constructors
 * @since 0.1.0
 */
export const loadBody = (text: string, baseDirectory: string): FlowBodyPrompt => {
  const { inputs } = declaredInputs(Frontmatter.parse({ text, path: baseDirectory }).fields)
  return new FlowBodyPrompt({
    text: Frontmatter.split(text).body,
    baseDirectory,
    ...(inputs.length === 0 ? {} : { inputs })
  })
}

/**
 * Renders decoded markdown-flow arguments using the compatible skill convention.
 *
 * Declared inputs are not filled here: pass what {@link fillInputs} returns.
 *
 * @category rendering
 * @since 0.1.0
 */
export const renderPrompt = (body: FlowBodyPrompt, input: { readonly args: string }): string =>
  [
    body.text,
    "",
    "Supporting skill resources are available relative to this skill directory but are not loaded into context unless needed:",
    "<skill_resources>",
    `- Base directory: ${body.baseDirectory}`,
    "- Resolve relative resource paths from this directory and read only the files you need.",
    "</skill_resources>",
    ...(input.args === "" ? [] : ["", input.args])
  ].join("\n")

/**
 * Projects a registry descriptor into the one authoring value accepted by
 * `/core/Markdown`. This is the deliberate registry-to-core adapter
 * boundary; metadata is not independently reinterpreted downstream.
 *
 * An omitted capability declaration that discovery read as the wildcard stays
 * omitted; a declared list, including `[]`, remains the native flow and action
 * ceiling. So does the empty list discovery gives an undeclared flow from a
 * source whose `undeclaredCapabilities` is `"none"`: it is a denial, and
 * leaving it out here would turn it back into inherited authority.
 *
 * Every limit the author declared crosses it: `modelInvocable`, the budget's
 * ceilings, its `deadline` (the descriptor folds it into `budget`; core takes
 * it as the flow's own deadline), and the sandbox selection.
 *
 * @category conversions
 * @since 0.1.0
 */
export const toCoreFrontmatter = (descriptor: FlowDescriptorType): CoreMarkdown.MarkdownFrontmatter => {
  const { deadline, ...ceilings } = descriptor.budget ?? {}
  return {
    name: descriptor.name,
    description: descriptor.description,
    flows: descriptor.flows,
    capabilities: Object.hasOwn(descriptor.frontmatter, "capabilities") || !descriptor.capabilities.includes("*")
      ? descriptor.capabilities
      : undefined,
    effects: descriptor.effects,
    ...(Option.getOrUndefined(descriptor.model) === undefined
      ? {}
      : { model: Option.getOrThrow(descriptor.model) }),
    ...(Option.getOrUndefined(descriptor.placement) === undefined
      ? {}
      : { placement: Option.getOrThrow(descriptor.placement) }),
    modelInvocable: descriptor.modelInvocable,
    ...(Object.keys(ceilings).length === 0 ? {} : { budget: ceilings }),
    ...(deadline === undefined ? {} : { deadline }),
    ...(descriptor.sandbox === undefined ? {} : { sandbox: descriptor.sandbox })
  }
}

const deriveName = (
  options: FromMarkdownOptions,
  fields: Record<string, unknown>,
  warnings: Array<DiscoveryWarning>
): string => {
  if (options.naming === "frontmatter") {
    const derived = Names.deriveFromFrontmatter({ fields, dirBasename: options.dirBasename, path: options.path })
    warnings.push(...derived.warnings)
    return derived.name
  }

  if (Object.hasOwn(fields, "name")) {
    warnings.push({
      code: "name_field_ignored",
      path: options.path,
      message: "Ignoring frontmatter name because this source uses path-derived names"
    })
  }
  return Option.getOrElse(options.name, () => options.dirBasename)
}

const deriveCapabilities = (
  fields: Record<string, unknown>,
  delegation: ReturnType<typeof unprojectableDelegation> | undefined,
  undeclared: "all" | "none",
  path: string,
  warnings: Array<DiscoveryWarning>
): ReadonlyArray<string> | undefined => {
  if (!Object.hasOwn(fields, "capabilities")) {
    // Silence widens authority only where the source says it may. A pack or a
    // skill library is someone else's text, so leaving the field out there
    // grants nothing instead of everything.
    if (undeclared === "none") {
      warnings.push({
        code: "unprojectable_authority",
        path,
        message:
          "Markdown authority is not declared; the flow receives no capability. Declare `capabilities` to grant some"
      })
      return []
    }
    warnings.push({
      code: "unprojectable_authority",
      path,
      message: delegation === undefined
        ? "Markdown authority is not declared; the flow receives every capability"
        : "Delegated flow authority cannot be projected statically; the flow receives every capability"
    })
    return delegation?.capabilities ?? ["*"]
  }

  const value = fields.capabilities
  let capabilities: ReadonlyArray<string>
  if (typeof value === "string") {
    warnings.push({
      code: "invalid_capabilities",
      path,
      message: "Frontmatter capabilities should be a string array; accepting the space-separated string"
    })
    capabilities = value.split(/\s+/).filter((capability) => capability.length > 0)
  } else if (
    Array.isArray(value) &&
    value.every((capability): capability is string => typeof capability === "string")
  ) {
    capabilities = value
  } else {
    // A typo in a narrow list must not widen it to every capability, so the
    // flow is not discovered until the value is a string array.
    warnings.push({
      code: "invalid_capabilities",
      path,
      message: `Frontmatter capabilities must be a string array, got ${
        JSON.stringify(value)
      }; the flow is not discovered`
    })
    return undefined
  }

  // The declaration is the ceiling of the delegate grant: it narrows the
  // wildcard and can never widen past it.
  return delegation === undefined ? capabilities : narrowDelegation(delegation.capabilities, capabilities)
}

const deriveFlows = (
  fields: Record<string, unknown>,
  path: string,
  warnings: Array<DiscoveryWarning>
): ReadonlyArray<string> => {
  const value = fields.flows ?? fields["allowed-tools"]
  if (value === undefined) return []
  if (typeof value === "string") {
    return value.split(/\s+/).filter((flow) => flow.length > 0)
  }
  if (Array.isArray(value) && value.every((flow): flow is string => typeof flow === "string")) {
    return value
  }
  warnings.push({
    code: "invalid_allowed_tools",
    path,
    message: "Ignoring malformed flows; expected a string array or Agent Skills allowed-tools string"
  })
  return []
}

const deriveModelInvocable = (
  fields: Record<string, unknown>,
  path: string,
  warnings: Array<DiscoveryWarning>
): boolean => {
  if (!Object.hasOwn(fields, "disable-model-invocation")) {
    return true
  }
  if (
    fields["disable-model-invocation"] === true ||
    fields["disable-model-invocation"] === "true"
  ) {
    return false
  }
  if (
    fields["disable-model-invocation"] === false ||
    fields["disable-model-invocation"] === "false"
  ) {
    return true
  }

  warnings.push({
    code: "invalid_model_invocation",
    path,
    message: "Disabling model invocation; disable-model-invocation must be a boolean"
  })
  return false
}

const effectWarning = (problem: EffectProblem, path: string): DiscoveryWarning => {
  switch (problem._tag) {
    case "unreadableDeclaration":
      return {
        code: "invalid_effect_declaration",
        path,
        message: "Frontmatter effects must be an object; using conservative effects"
      }
    case "unreadableMember":
      return {
        code: "invalid_effect_declaration",
        path,
        message: `Frontmatter effects.${problem.member} must be a string array; using the conservative wildcard`
      }
    case "invalidMode":
      return {
        code: "invalid_effect_declaration",
        path,
        message: "Frontmatter effects.mode must be hermetic or expected; using expected"
      }
    case "invalidOnConflict":
      return {
        code: "invalid_effect_declaration",
        path,
        message: "Frontmatter effects.onConflict must be serialize, lane, or fail; using serialize"
      }
    case "invalidTier":
      return {
        code: "invalid_effect_tier",
        path,
        message: "Ignoring invalid effects.tier; using irreversible"
      }
    case "underClassifiedTier":
      return {
        code: "invalid_effect_tier",
        path,
        message: `Effect tier ${problem.declared} under-classifies declared authority; using ${problem.projected}`
      }
  }
}

const deriveEffects = (
  fields: Record<string, unknown>,
  capabilities: ReadonlyArray<string>,
  path: string,
  warnings: Array<DiscoveryWarning>
): EffectDeclaration => {
  const value = fields.effects
  const object = typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
  const paths = (key: "reads" | "writes"): ReadonlyArray<string> | "unreadable" | undefined => {
    const candidate = object?.[key]
    if (candidate === undefined) return undefined
    return Array.isArray(candidate) && candidate.every((item): item is string => typeof item === "string")
      ? candidate
      : "unreadable"
  }
  const literal = (key: "mode" | "onConflict" | "tier"): string | undefined => {
    const candidate = object?.[key]
    if (candidate === undefined) return undefined
    return typeof candidate === "string" ? candidate : "unreadable"
  }
  const projection = projectEffects({
    capabilities,
    declaration: value === undefined
      ? undefined
      : object === undefined
      ? "unreadable"
      : {
        reads: paths("reads"),
        writes: paths("writes"),
        mode: literal("mode"),
        onConflict: literal("onConflict"),
        tier: literal("tier")
      }
  })
  for (const problem of projection.problems) {
    warnings.push(effectWarning(problem, path))
  }
  return projection.effects
}

/** The accepted placements, spelled the way the warning reads them back. */
const placements = `${Placement.literals.slice(0, -1).join(", ")}, or ${Placement.literals.at(-1)}`

const isPlacement = Schema.is(Placement)

const derivePlacement = (
  fields: Record<string, unknown>,
  path: string,
  warnings: Array<DiscoveryWarning>
): Option.Option<Placement> => {
  const value = fields.placement
  if (value === undefined) return Option.none()
  if (isPlacement(value)) return Option.some(value)
  warnings.push({
    code: "invalid_placement",
    path,
    message: `Ignoring invalid placement; expected ${placements}`
  })
  return Option.none()
}

/** The host names `@smthrs/sandbox` `Sandbox.validateNetworkPolicy` accepts, checked here so discovery refuses them first. */
const sandboxHostLabel = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
const sandboxHost = new RegExp(`^(?:\\*\\.)?(?:${sandboxHostLabel}\\.)*${sandboxHostLabel}$`, "i")

const sandboxKeys = new Set(["provider", "network", "cpus", "memoryMib", "timeoutSecs"])

/**
 * Reads the frontmatter sandbox selection.
 *
 * ```yaml
 * sandbox:
 *   provider: container
 *   network: none        # or open, or { allow: [api.github.com] }
 *   cpus: 2
 *   memoryMib: 2048
 *   timeoutSecs: 900
 * ```
 *
 * Every malformed part refuses the flow instead of being dropped: a flow that
 * asked for isolation and is discovered without it would run on the host its
 * author meant to keep it off. YAML's failsafe schema supplies strings, so the
 * numeric limits are decoded here; `cpus` may be fractional, the others are
 * positive safe integers.
 */
const deriveSandbox = (
  fields: Record<string, unknown>,
  path: string,
  warnings: Array<DiscoveryWarning>
): SandboxSelection | "refused" | undefined => {
  const value = fields.sandbox
  if (value === undefined) return undefined
  const refuse = (message: string): "refused" => {
    warnings.push({ code: "invalid_sandbox", path, message: `${message}; the flow is not discovered` })
    return "refused"
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return refuse("Frontmatter sandbox must be an object with a provider")
  }
  const declared = value as Record<string, unknown>
  for (const key of Object.keys(declared)) {
    if (!sandboxKeys.has(key)) return refuse(`Unknown frontmatter sandbox key: ${key}`)
  }
  const provider = declared.provider
  if (!Schema.is(SandboxProvider)(provider)) {
    return refuse(
      `Unknown sandbox provider ${JSON.stringify(provider ?? null)}; expected one of ${
        SandboxProvider.literals.join(", ")
      }`
    )
  }
  // The raw value, not the derived one: an unreadable placement is dropped by
  // `derivePlacement`, and a typo there must not read as agreement.
  const placement = fields.placement
  if (placement !== undefined && placement !== "sandbox") {
    return refuse(`Frontmatter sandbox conflicts with placement ${JSON.stringify(placement)}`)
  }

  let network: SandboxSelection["network"]
  const declaredNetwork = declared.network
  if (declaredNetwork === "none" || declaredNetwork === "open") {
    network = declaredNetwork
  } else if (
    typeof declaredNetwork === "object" && declaredNetwork !== null && !Array.isArray(declaredNetwork) &&
    Object.keys(declaredNetwork).every((key) => key === "allow")
  ) {
    const allow = (declaredNetwork as Record<string, unknown>).allow
    if (
      !Array.isArray(allow) ||
      !allow.every((host): host is string => typeof host === "string" && host.length <= 253 && sandboxHost.test(host))
    ) {
      return refuse("Frontmatter sandbox.network.allow must be a list of host names")
    }
    network = { allow: [...allow] }
  } else if (declaredNetwork !== undefined) {
    return refuse("Frontmatter sandbox.network must be none, open or { allow: [hosts] }")
  }

  const limits: { cpus?: number; memoryMib?: number; timeoutSecs?: number } = {}
  for (const key of ["cpus", "memoryMib", "timeoutSecs"] as const) {
    const candidate = declared[key]
    if (candidate === undefined) continue
    const parsed = typeof candidate === "string" && candidate.trim() !== "" ? Number(candidate) : Number.NaN
    const valid = key === "cpus"
      ? Number.isFinite(parsed) && parsed > 0
      : Number.isSafeInteger(parsed) && parsed > 0
    if (!valid) {
      return refuse(`Frontmatter sandbox.${key} must be a positive ${key === "cpus" ? "number" : "whole number"}`)
    }
    limits[key] = parsed
  }

  return {
    provider,
    ...(network === undefined ? {} : { network }),
    ...limits
  }
}

/**
 * Reads a declared budget: the tokens, milliseconds and dollars this flow
 * asks a control plane to approve for one of its runs, and what exceeding them
 * does. Frontmatter declares it in YAML; a module declares the same keys as a
 * `Flow.make` literal, which discovery reads into `fields.budget` and names
 * in warnings by `label`.
 *
 * ```yaml
 * budget:
 *   tokens: 120000
 *   milliseconds: 900000
 *   usd: 2.5
 *   onExceeded: park
 * ```
 *
 * A malformed member is not read, and is reported as an `invalid_budget`
 * warning instead. It has no conservative reading to fall back on: zero
 * refuses the run's first call, and dropping it leaves the run unbounded. So
 * every caller refuses a flow whose budget pushed `invalid_budget`, and the
 * operator reads why through `registry.warnings()`.
 *
 * @category parsing
 * @since 1.0.0-rc.1
 */
export const deriveBudget = (
  fields: Record<string, unknown>,
  path: string,
  warnings: Array<DiscoveryWarning>,
  label = "Frontmatter budget"
): FlowBudget | undefined => {
  const value = fields.budget
  if (value === undefined) return undefined
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    warnings.push({
      code: "invalid_budget",
      path,
      message: `${label} must be an object of tokens, milliseconds and usd; flow refused`
    })
    return undefined
  }

  const declared = value as Record<string, unknown>
  // YAML's failsafe schema supplies strings, while already-sanitized JSON may
  // supply numbers. Both must become positive safe integers so the durable
  // envelope preserves them exactly.
  const ceiling = (key: "tokens" | "milliseconds"): number | undefined => {
    const candidate = declared[key]
    if (candidate === undefined) return undefined
    const parsed = typeof candidate === "number"
      ? candidate
      : typeof candidate === "string"
      ? Number(candidate)
      : Number.NaN
    if (Number.isSafeInteger(parsed) && parsed > 0) return parsed
    warnings.push({
      code: "invalid_budget",
      path,
      message: `${label}.${key} must be a positive safe integer; flow refused`
    })
    return undefined
  }

  const tokens = ceiling("tokens")
  const milliseconds = ceiling("milliseconds")
  const usd = ((): number | undefined => {
    const candidate = declared.usd
    if (candidate === undefined) return undefined
    const parsed = typeof candidate === "number"
      ? candidate
      : typeof candidate === "string" && candidate.trim() !== ""
      ? Number(candidate)
      : Number.NaN
    if (Number.isFinite(parsed) && parsed > 0) return parsed
    warnings.push({
      code: "invalid_budget",
      path,
      message: `${label}.usd must be a positive dollar amount; flow refused`
    })
    return undefined
  })()
  const choice = (): BudgetOnExceeded | undefined => {
    const candidate = declared.onExceeded
    if (candidate === undefined || Schema.is(BudgetOnExceeded)(candidate)) return candidate
    warnings.push({
      code: "invalid_budget",
      path,
      message: `${label}.onExceeded must be one of ${BudgetOnExceeded.literals.join(", ")}; flow refused`
    })
    return undefined
  }
  const onExceeded = choice()
  // A misspelled ceiling is the failure mode this catches: `budget.token` reads
  // as no declaration at all, and an unbounded run is the last thing an author
  // who wrote a budget expects to get back in silence.
  for (const key of Object.keys(declared)) {
    if (key === "tokens" || key === "milliseconds" || key === "usd" || key === "onExceeded") continue
    warnings.push({
      code: "invalid_budget",
      path,
      message: `${label} has an unknown key: ${key}`
    })
  }
  if (tokens === undefined && milliseconds === undefined && usd === undefined) return undefined
  return {
    ...(tokens === undefined ? {} : { tokens }),
    ...(milliseconds === undefined ? {} : { milliseconds }),
    ...(usd === undefined ? {} : { usd }),
    ...(onExceeded === undefined ? {} : { onExceeded })
  }
}

/**
 * Reads the frontmatter deadline: the wall-clock time one run may take,
 * counted from its first start, as a duration (`30 minutes`, `2 hours`) or
 * whole milliseconds.
 *
 * ```yaml
 * deadline: 30 minutes
 * ```
 *
 * An unreadable explicit deadline produces a warning and refuses admission.
 */
const deriveDeadline = (
  fields: Record<string, unknown>,
  path: string,
  warnings: Array<DiscoveryWarning>
): number | undefined => {
  const value = fields.deadline
  if (value === undefined) return undefined
  const milliseconds = deadlineMillis(value)
  if (milliseconds !== undefined) return milliseconds
  warnings.push({
    code: "invalid_deadline",
    path,
    message: "Frontmatter deadline must be a positive duration such as 30 minutes, or whole milliseconds; flow refused"
  })
  return undefined
}

const validateStandardFields = (
  fields: Record<string, unknown>,
  path: string,
  warnings: Array<DiscoveryWarning>
): void => {
  if (Object.hasOwn(fields, "license") && typeof fields.license !== "string") {
    warnings.push({
      code: "invalid_license",
      path,
      message: "Frontmatter license must be a string when provided"
    })
  }

  if (Object.hasOwn(fields, "compatibility")) {
    const compatibility = fields.compatibility
    if (typeof compatibility !== "string" || [...compatibility].length > 500) {
      warnings.push({
        code: "invalid_compatibility",
        path,
        message: "Frontmatter compatibility must be a string of at most 500 characters"
      })
    }
  }

  if (Object.hasOwn(fields, "metadata")) {
    const metadata = fields.metadata
    if (
      typeof metadata !== "object" ||
      metadata === null ||
      Array.isArray(metadata) ||
      !Object.values(metadata).every((value) => typeof value === "string")
    ) {
      warnings.push({
        code: "invalid_metadata",
        path,
        message: "Frontmatter metadata must be a string-to-string mapping"
      })
    }
  }
}

const warnUnsupportedSchema = (
  fields: Record<string, unknown>,
  path: string,
  warnings: Array<DiscoveryWarning>
): void => {
  for (const key of ["input", "schema"]) {
    if (Object.hasOwn(fields, key)) {
      warnings.push({
        code: "unsupported_input_schema",
        path,
        message: `Ignoring unsupported markdown flow ${key} frontmatter`
      })
    }
  }
}

const knownFields = new Set([
  "name",
  "description",
  "license",
  "compatibility",
  "allowed-tools",
  "flows",
  "model",
  "effort",
  "capabilities",
  "effects",
  "placement",
  "sandbox",
  "budget",
  "deadline",
  "metadata",
  "disable-model-invocation",
  "input",
  "schema"
])

const warnUnknownFields = (fields: Record<string, unknown>, path: string, warnings: Array<DiscoveryWarning>): void => {
  for (const key of Object.keys(fields)) {
    if (!knownFields.has(key)) {
      warnings.push({
        code: "unknown_frontmatter_key",
        path,
        message: `Unknown frontmatter key: ${key}`
      })
    }
  }
}

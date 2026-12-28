import * as Cloudflare from "@alchemy.run/cloudflare"
import * as Alchemy from "alchemy"
import { Config, Effect, Schema } from "effect"
import { deferred } from "vibelang-unplugin/deferred"
import { Request } from "./src/tree.ts"

/** Days before a closed question is searched again, or `never` to only reread the pages its answer cites. */
const Revisit = Schema.String.check(
  Schema.makeFilter((value) => value === "never" || (/^\d{1,3}$/u.test(value) && Number(value) <= 365))
)

export default Alchemy.Stack(
  "smithers-research",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function*() {
    const topic = yield* Config.schema(Request.fields.topic, "RESEARCH_TOPIC")
    const campaign = yield* Config.NonEmptyString("RESEARCH_CAMPAIGN")
    const schedule = yield* Config.String("RESEARCH_CRON").pipe(Config.withDefault(""))
    const maxResearchers = yield* Config.schema(Request.fields.maxResearchers, "RESEARCH_MAX").pipe(
      Config.withDefault(100)
    )
    const revisit = yield* Config.schema(Revisit, "RESEARCH_REVISIT_DAYS").pipe(Config.withDefault("7"))
    return yield* Cloudflare.Worker("smithers-research", {
      main: "src/worker.ts",
      compatibility: { date: "2026-10-01", flags: ["nodejs_compat"] },
      build: { input: { plugins: [deferred("rolldown")] } },
      workersDev: { enabled: false, previewsEnabled: false },
      crons: schedule.trim() ? [schedule.trim()] : [],
      observability: { enabled: true },
      env: {
        TREES: Cloudflare.DurableObject("ResearchTree", { storage: "sqlite" }),
        TOPIC: topic,
        CAMPAIGN: campaign,
        MAX_RESEARCHERS: String(maxResearchers),
        REVISIT_DAYS: revisit === "never" ? "" : revisit,
        OPENAI_API_KEY: Config.schema(Schema.Redacted(Schema.NonEmptyString), "OPENAI_API_KEY")
      }
    })
  })
)

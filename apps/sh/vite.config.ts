import { logoBoards, socialCards } from "./scripts/brand.mjs"
import { directory } from "./scripts/open-source.mjs"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { CLOUD_FORK_INSTANCE, COMPUTE_PACKS, cloudForkChargeMicroUsd } from "@smthrs/mvp/contracts/billing"
import { money, quote, sessionMinutes } from "./src/ui/CloudPricing.ts"
import vibelang from "vibelang-vite"
import { fill } from "./src/fill.ts"
import { LOCAL_VALUES } from "./src/localPath.ts"
import { cloudSalesEnabled, cloudWaitlist } from "./src/protocol/CloudAccess.ts"
import { defineConfig } from "vite"

const sales = cloudSalesEnabled(process.env.SH_CLOUD_SALES)

export default defineConfig({
  define: { "import.meta.env.SH_CLOUD_SALES": JSON.stringify(sales ? "enabled" : "waitlist") },
  plugins: [
    vibelang(),
    {
      name: "cloud-pricing",
      // Publish a useful page even for crawlers and browsers without JavaScript.
      transformIndexHtml: {
        order: "pre",
        handler(html, context) {
          if (context.filename.endsWith("/brand.html")) return html.replace("{{logos}}", logoBoards).replace("{{cards}}", socialCards)
          if (context.filename.endsWith("/open-source.html")) return html.replace("{{directory}}", () => directory())
          if (context.filename.endsWith("/index.html")) return fill(html, { ...LOCAL_VALUES, cloudNav: sales ? "Pricing" : "Waitlist" })
          if (!context.filename.endsWith("/pricing.html")) return html
          return sales ? readFileSync(resolve(import.meta.dirname, "src/ui/paid-pricing.html"), "utf8") : html
        },
      },
    },
    {
      name: "cloud-offer",
      transformIndexHtml(html, context) {
        if (!context.filename.endsWith("/pricing.html")) return html
        if (!sales) return html.replace("{{waitlist}}", cloudWaitlist)
        const [short, long] = sessionMinutes
        const { vcpu, memoryMib, diskMb } = CLOUD_FORK_INSTANCE
        return fill(html, {
          minute: money(cloudForkChargeMicroUsd(60)),
          machine: `${vcpu} vCPUs · ${memoryMib / 1024} GiB RAM · ${diskMb / 1000} GB disk`,
          packs: new Intl.ListFormat("en", { type: "disjunction" }).format(COMPUTE_PACKS.map(pack => pack.label)),
          short, long, longHold: quote(long, 0).held, ...quote(short, 10),
        })
      },
    },
  ],
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: process.env.SMITHERS_SH_API ?? "http://127.0.0.1:8787",
        changeOrigin: true,
        ws: true,
      },
      "/auth": {
        target: process.env.SMITHERS_SH_API ?? "http://127.0.0.1:8787",
        changeOrigin: true,
      },
    },
  },
  // Alchemy builds a Worker alongside the client. Only the client takes HTML entries.
  environments: {
    client: {
      build: {
        rolldownOptions: {
          input: {
            index: resolve(import.meta.dirname, "index.html"),
            ci: resolve(import.meta.dirname, "ci.html"),
            agents: resolve(import.meta.dirname, "agents.html"),
            brand: resolve(import.meta.dirname, "brand.html"),
            directory: resolve(import.meta.dirname, "open-source.html"),
            pricing: resolve(import.meta.dirname, "pricing.html"),
          },
        },
      },
    },
  },
  build: {
    target: "es2022",
    sourcemap: true,
  },
})

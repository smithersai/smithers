import { Smithers } from "@smthrs/targets"

/** The debugger and everything its suite and its typecheck read. */
const sources = [
  Smithers.glob("src/**"),
  Smithers.glob("flows/**"),
  Smithers.glob("examples/**"),
  Smithers.glob("test/**"),
  Smithers.glob("bin/**"),
  Smithers.file("index.html"),
  Smithers.file("vite.config.ts"),
  Smithers.file("tsconfig.json"),
  Smithers.file("package.json")
]

/** Verify the debugger, both MCP transports and the browser on the apps runner. */
const test = Smithers.Vitest({
  tests: [Smithers.glob("test/**/*.test.ts")],
  sources,
  config: Smithers.file("vitest.config.ts"),
  environment: "node",
  coverage: false,
  passWithNoTests: false,
  cwd: "apps/debugger"
})

/** Typecheck with the VibeLang compiler: the core imports workspace packages written in `.vibe`. */
const check = Smithers.Shell.Test({
  summary: "Typecheck the debugger, its flows and its tests with the VibeLang compiler.",
  shell: "cd apps/debugger && pnpm check",
  data: [...sources, Smithers.file("vitest.config.ts")],
  timeout: "5m"
})

export const Package = Smithers.Package({ targets: { check, test } })

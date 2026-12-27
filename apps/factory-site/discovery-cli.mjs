import { readFileSync, statSync } from "node:fs"
import { discover } from "./discovery.mjs"

// Extract only known action names. Ignore prompts, replies, shell arguments and tool results.
function capture(agent, raw) {
  const names = new Map([
    ["Read", "inspect"],
    ["read_file", "inspect"],
    ["read_many_files", "inspect"],
    ["Grep", "search"],
    ["Glob", "search"],
    ["glob", "search"],
    ["search_file_content", "search"],
    ["Edit", "edit"],
    ["Write", "edit"],
    ["MultiEdit", "edit"],
    ["replace", "edit"],
    ["write_file", "edit"],
    ["apply_patch", "edit"]
  ])
  const actions = []
  function take(call) {
    if (names.has(call?.name)) actions.push(names.get(call.name))
    if (!["Bash", "exec_command", "run_shell_command"].includes(call?.name)) return
    const args = typeof call.arguments === "string" ? JSON.parse(call.arguments) : (call.input ?? call.args)
    const command = args?.cmd ?? args?.command
    if (typeof command !== "string") return
    if (/^\s*(?:rg|find|grep)\b/.test(command)) actions.push("search")
    else if (/^\s*(?:cat|head|tail|sed|ls)\b/.test(command)) actions.push("inspect")
    else if (/^\s*(?:git|jj) (?:diff|show|status)\b/.test(command)) actions.push("review")
    else if (/^\s*(?:(?:bun|npm|pnpm|yarn|cargo|go) (?:run )?test|node --test|pytest)\b/.test(command))
      actions.push("test")
  }
  if (agent === "gemini") {
    for (const message of JSON.parse(raw).messages) {
      if (message.type === "gemini") for (const call of message.toolCalls ?? []) take(call)
    }
  } else {
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue
      const record = JSON.parse(line)
      if (agent === "claude" && record.type === "assistant" && Array.isArray(record.message?.content)) {
        for (const call of record.message.content) if (call.type === "tool_use") take(call)
      }
      if (
        agent === "codex" &&
        record.type === "response_item" &&
        ["function_call", "custom_tool_call"].includes(record.payload?.type)
      ) {
        take(record.payload)
      }
    }
  }
  if (!actions.length) throw new Error()
  return { agent, steps: actions }
}

const args = process.argv.slice(2)
const extract = args.length === 3 && args[0] === "--capture" && ["claude", "codex", "gemini"].includes(args[1])
const exportSkill = args.length === 3 && args[0] === "--accept" && /^[1-9]\d*$/.test(args[1])
if (!extract && !exportSkill && args.length !== 1) {
  console.error("Usage: node discovery-cli.mjs [--capture claude|codex|gemini | --accept NUMBER] FILE")
  process.exitCode = 1
} else {
  try {
    const file = args.at(-1)
    const stat = statSync(file)
    if (!stat.isFile() || stat.size > (extract ? 64 : 4) * 1024 * 1024) throw new Error()
    const raw = readFileSync(file, "utf8")
    if (extract) {
      console.log(JSON.stringify(capture(args[1], raw)))
    } else {
      const { proposals, roots, skill } = discover(JSON.parse(raw))
      if (exportSkill) {
        const selected = proposals[Number(args[1]) - 1]
        if (selected?.check.result !== "passed") throw new Error()
        process.stdout.write(skill(selected.steps))
      } else {
        console.log(
          JSON.stringify(
            {
              activity: roots.map((run) => run.overall),
              proposals: proposals.map(({ steps, examples, check }, i) => ({
                number: i + 1,
                steps,
                examples: examples.length,
                replay: check.result,
                savedSeconds: check.saved
              }))
            },
            null,
            2
          )
        )
      }
    }
  } catch {
    // Parser errors can include snippets of private inputs.
    console.error("Check the selected file, format and procedure number. Export requires a passing replay.")
    process.exitCode = 1
  }
}

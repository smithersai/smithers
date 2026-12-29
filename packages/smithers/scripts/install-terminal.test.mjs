// Runs the shipped installer offline, as `curl | sh` does. Only the network edge is replaced: `curl` serves a local
// archive, and the `npm` inside it writes a small CLI that records its arguments. The shell, checksum, tar, file
// changes and terminal are real. PATH holds only the utilities listed here, so a hidden need for Node or npm fails.
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { manifest } from "./lock-terminal.mjs"

const source = readFileSync(new URL("./install-terminal.sh", import.meta.url), "utf8")
const lockfile = readFileSync(new URL("./install-terminal.lock.json", import.meta.url), "utf8")
const version = source.match(/^package=@smthrs\/cli@(\d+\.\d+\.\d+(?:-rc\.\d+)?)$/m)?.[1]
const nodeVersion = source.match(/^node_version=(\d+\.\d+\.\d+)$/m)?.[1]
/** The one release whose bare command the installer completes. It stays here when the pin moves on. */
const bridged = "1.0.0-rc.29"
/** The lone flags that start a session, as in `sessionArguments` in src/cli/Entry.ts. */
const shortcuts = ["-c", "--continue", "-r", "--resume"]
const utilities = [
  "cat", "chmod", "cut", "env", "grep", "gzip", "ls", "mkdir", "mktemp", "mv", "rm", "rmdir", "sed", "sh", "tar"
]
const pty = ["/usr/bin/script", "/bin/script"].find((path) => existsSync(path))
const posix = { skip: process.platform === "win32" }
const terminal = { skip: pty === undefined }

const quote = (text) => `'${text.replaceAll("'", `'\\''`)}'`
const locate = (name) => spawnSync("/bin/sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).stdout.trim()

function machine(t, { system = "Linux", cpu = "x86_64", target = "linux-x64" } = {}) {
  const digester = locate("sha256sum") ? "sha256sum" : "shasum"
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "install-terminal-")))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const home = join(dir, "it's home"), tools = join(dir, "tools"), log = join(dir, "log")
  const root = join(home, ".smthrs"), command = join(root, "bin/smthrs")
  mkdirSync(home)
  mkdirSync(log)

  const program = (path, body) => {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  }
  for (const name of [...utilities, digester]) program(join(tools, name), `exec ${quote(locate(name))} "$@"`)
  // Says when the echo is off, so a test types a key only then, as a person reading the prompt does.
  program(join(tools, "stty"), `if [ -e "$LOG/no-stty" ]; then exit 1; fi
${quote(locate("stty"))} "$@" || exit 1
case "$1" in
  -echo) : >"$LOG/hidden" ;;
  -g) ;;
  *) : >"$LOG/restored" ;;
esac`)
  program(join(tools, "uname"), `case $1 in -s) echo ${system} ;; -m) echo ${cpu} ;; esac`)
  program(join(tools, "curl"), `call=$*
case $call in *.lock.json) log=lock ;; *) log=curl ;; esac
printf '%s\\n' "$call" >>"$LOG/$log"
out=
while [ $# -gt 1 ]; do if [ "$1" = -o ]; then out=$2; fi; shift; done
if [ $log = lock ]; then if [ -e "$LOG/no-lock" ]; then exit 22; fi; cat "$LOCKFILE" >"$out"; exit; fi
if [ -n "$out" ]; then cat "$ARCHIVE" >"$out"; else cat "$INSTALLER"; fi`)

  /** A Node that reports what the test says and runs scripts on the real one, with the stub npm beside it. */
  const runtime = (bin, label) => {
    program(join(bin, "node"), `if [ "$1" = --version ]; then echo v${label}; exit; fi
if [ "$1" = -p ]; then echo "$FACTS"; exit; fi
exec ${quote(process.execPath)} "$@"`)
    program(join(bin, "npm"), `printf '%s\\n' "$@" >"$LOG/npm"
{ command -v node; env | sed -n '/^[Nn][Pp][Mm]_/p'; } >"$LOG/npm-env"
if [ -e "$LOG/npm-fails" ]; then exit 1; fi
if [ -e "$LOG/during-npm" ]; then mv "$LOG/during-npm" "$LOG/hook"; . "$LOG/hook"; fi
while [ $# -gt 0 ]; do if [ "$1" = --prefix ]; then prefix=$2; fi; shift; done
cat "$prefix/package.json" >"$LOG/npm-root"
cat "$prefix/unused/package.json" >"$LOG/npm-unused"
rm -f "$LOG/npm-lock"
if [ -e "$prefix/package-lock.json" ]; then cat "$prefix/package-lock.json" >"$LOG/npm-lock"; fi
mkdir -p "$prefix/node_modules/@smthrs/cli/bin"
cat "$CLI" >"$prefix/node_modules/@smthrs/cli/bin/smithers.mjs"`)
  }
  const name = `node-v${nodeVersion}-${target}`, archive = join(dir, "node.tar.gz")
  runtime(join(dir, "dist", name, "bin"), nodeVersion)
  execFileSync("tar", ["-czf", archive, "-C", join(dir, "dist"), name], {
    env: { ...process.env, COPYFILE_DISABLE: "1" }
  })

  // Pin the local archive the same way the script pins the real one, so its own check runs on real bytes.
  const pin = new RegExp(`(target=${target} sha=)[0-9a-f]{64} `)
  assert.match(source, pin)
  const digest = createHash("sha256").update(readFileSync(archive)).digest("hex")
  const installer = source.replace(pin, (_, prefix) => `${prefix}${digest} `)
  writeFileSync(join(dir, "installer.sh"), installer)
  writeFileSync(join(dir, "lock.json"), lockfile)

  /**
   * The version npm serves next. Its `tui` starts unless the test asks for a model or a failure: then it refuses as
   * 1.0.0-rc.29 does, before it opens a session.
   */
  const publish = (number) =>
    writeFileSync(join(dir, "cli.mjs"), `import { appendFileSync, existsSync, readFileSync } from "node:fs"
const args = process.argv.slice(2), env = process.env
const refuse = (text) => {
  appendFileSync(env.LOG + "/refused", "refused\\n")
  console.error(text)
  process.exit(1)
}
if (args[0] === "--version") console.log(${JSON.stringify(number)})
else if (args.includes("--help")) console.log("help")
else {
  if (existsSync(env.LOG + "/broken")) refuse(readFileSync(env.LOG + "/broken", "utf8"))
  const model = env.SMITHERS_OPENAI_AUTH === "chatgpt" || env.OPENAI_API_KEY || env.ANTHROPIC_API_KEY || existsSync(env.HOME + "/claude-login")
  if (existsSync(env.LOG + "/needs-model") && !model) {
    refuse("No model is available. Run codex login for the ChatGPT subscription, or set a provider API key.")
  }
  appendFileSync(env.LOG + "/cli", JSON.stringify(args) + "\\n")
  appendFileSync(env.LOG + "/cwd", process.cwd() + "\\n")
  appendFileSync(env.LOG + "/session", JSON.stringify([env.SMITHERS_OPENAI_AUTH ?? null, process.stderr.isTTY === true]) + "\\n")
  appendFileSync(env.LOG + "/approve", (env.SMITHERS_TUI_APPROVE ?? "unset") + "\\n")
  appendFileSync(env.LOG + "/keys",JSON.stringify([env.OPENAI_API_KEY ?? null, env.ANTHROPIC_API_KEY ?? null]) + "\\n")
  process.exitCode = 7
}
`)
  publish(version)

  const options = (extra) => ({
    cwd: dir,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      PATH: tools, HOME: home, SHELL: "/bin/sh", TERM: "xterm", LOG: log,
      ARCHIVE: archive, INSTALLER: join(dir, "installer.sh"), LOCKFILE: join(dir, "lock.json"), CLI: join(dir, "cli.mjs"), ...extra
    }
  })
  const calls = (file) =>
    existsSync(join(log, file)) ? readFileSync(join(log, file), "utf8").trimEnd().split("\n") : []
  const started = () => {
    const args = calls("cli").map((line) => JSON.parse(line))
    rmSync(join(log, "cli"), { force: true })
    return args
  }
  const install = (args = [], extra = {}, text = installer) =>
    spawnSync("/bin/sh", ["-s", "--", ...args], { ...options(extra), input: text })
  /** The installer as it would ship with another release pinned. */
  const pinned = (number) => installer.replace(/^package=.*$/m, `package=@smthrs/cli@${number}`)
  return {
    dir, home, tools, log, root, command, digester, program, runtime, publish, calls, started, install, pinned,
    /** Installs `number`, which npm now serves. */
    release: (number) => {
      publish(number)
      succeeds(install([], {}, pinned(number)))
    },
    /** Asks for something to happen once, or from now on, in the stubs above. */
    flag: (name, text = "") => writeFileSync(join(log, name), text),
    trees: (kind) => existsSync(join(root, kind)) ? readdirSync(join(root, kind)).sort() : [],
    shell: (line, extra = {}) => spawnSync("/bin/sh", ["-c", line], options(extra)),
    smthrs: (args = [], extra = {}) => spawnSync(command, args, options(extra)),
    /**
     * Runs the command on a real terminal, with `typed` waiting as its input. `script` starts a shell for the line, and
     * `exec` replaces it: a person's shell is not in the command's process group, so Ctrl+C must not end one here.
     * `hidden` is typed once the command has turned the echo off. A string in place of `args` is an installer action, run
     * with the script on stdin as `curl | sh` does.
     */
    terminal: (args = [], extra = {}, { redirect = "", typed = "", hidden } = {}) => {
      const invocation = typeof args === "string"
        ? `exec /bin/sh -s -- ${args} < "$INSTALLER"`
        : `exec ${[command, ...args].map(quote).join(" ")}${redirect}`
      // util-linux script runs -c with $SHELL. The shell being tested is
      // installer input and need not be installed on the machine running CI.
      const config = { ...options(extra), input: typed }
      const line = `export SHELL=${quote(config.env.SHELL)}; ${invocation}`
      config.env.SHELL = "/bin/sh"
      if (hidden !== undefined) {
        for (const marker of ["hidden", "restored"]) rmSync(join(log, marker), { force: true })
        const args = process.platform === "darwin" ? ["-q", "/dev/null", "/bin/sh", "-c", `read -r header || read -r header; ${line}`]
          : ["-q", "-e", "-c", line, "/dev/null"]
        // Keep the pipe open while the terminal reads the line. Closing it early lets
        // BSD script send EOF during the prompt. Send any next menu choice only after
        // the real stty has restored the terminal, including on Ctrl+C.
        const feed = `{
          wait_for() {
            left=200
            while [ ! -e "$LOG/$1" ]; do
              [ "$left" -gt 0 ] || exit 1
              left=$((left - 1))
              /bin/sleep 0.05
            done
          }
          printf '%s' "$1"
          wait_for hidden
          printf '%s' "$2"
          wait_for restored
          printf '%s' "$3"
        }`
        const end = hidden.includes("\n") ? hidden.indexOf("\n") + 1 : hidden.length
        const result = spawnSync("/bin/sh", [
          "-c", `${feed} | { shift 3; exec "$@"; }`, "sh", (process.platform === "darwin" ? "\n" : "") + typed,
          hidden.slice(0, end), hidden.slice(end), pty, ...args
        ], { ...config, input: "" })
        assert.ifError(result.error)
        assert.ok(existsSync(join(log, "restored")), "terminal echo was not restored")
        return { status: result.status, screen: result.stdout.replaceAll("\r\n", "\n"), started: started() }
      }
      // macOS script rejects Node's socket as stdin. Give it a pipe, then consume
      // the leading EOF it sends for non-terminal input and a blank header line.
      const result = process.platform === "darwin"
        ? spawnSync("/bin/sh", [
          "-c", 'cat | exec "$@"', "sh", pty, "-q", "/dev/null",
          "/bin/sh", "-c", `read -r header || read -r header; ${line}`
        ], { ...config, input: "\n" + typed })
        : spawnSync(pty, ["-q", "-e", "-c", line, "/dev/null"], config)
      assert.ifError(result.error)
      return { status: result.status, screen: result.stdout.replaceAll("\r\n", "\n"), started: started() }
    }
  }
}

const succeeds = (result) => assert.equal(result.status, 0, result.stdout + result.stderr)
const fails = (result, message) => {
  assert.equal(result.status, 1, result.stdout + result.stderr)
  assert.match(result.stderr, message)
}

for (const [system, cpu, target] of [
  ["Darwin", "arm64", "darwin-arm64"],
  ["Darwin", "x86_64", "darwin-x64"],
  ["Linux", "aarch64", "linux-arm64"],
  ["Linux", "x86_64", "linux-x64"]
]) {
  test(`${system} ${cpu} without Node installs in one private directory`, posix, (t) => {
    const box = machine(t, { system, cpu, target })
    const result = box.install([], {
      npm_config_global: "true", npm_config_prefix: join(box.dir, "global"), NPM_CONFIG_REGISTRY: "http://127.0.0.1:1"
    })
    succeeds(result)

    const [download, ...others] = box.calls("curl")
    assert.deepEqual(others, [])
    const [locked, ...more] = box.calls("lock")
    assert.deepEqual(more, [])
    assert.ok(locked.startsWith("--proto =https --tlsv1.2 -fsSL "))
    assert.ok(locked.endsWith(" https://raw.githubusercontent.com/smithersai/smithers/main/packages/smithers/scripts/install-terminal.lock.json"))
    assert.ok(download.includes("--proto =https"))
    assert.ok(download.endsWith(` https://nodejs.org/dist/v${nodeVersion}/node-v${nodeVersion}-${target}.tar.gz`))

    const npm = box.calls("npm")
    assert.equal(npm[0], "ci")
    assert.equal(box.calls("npm-lock").join("\n") + "\n", lockfile)
    for (const flag of ["--ignore-scripts", "--global=false", "--registry=https://registry.npmjs.org/"]) {
      assert.ok(npm.includes(flag), flag)
    }
    for (const flag of ["--prefix", "--cache", "--userconfig", "--globalconfig"]) {
      assert.ok(npm[npm.indexOf(flag) + 1].startsWith(`${box.root}/`), flag)
    }
    // The Agent SDK's own Claude Code is replaced by an empty local package, for this platform and either libc.
    const root = JSON.parse(box.calls("npm-root").join(""))
    assert.deepEqual(root, manifest(source))
    assert.deepEqual(root.dependencies, { "@smthrs/cli": version, effect: "4.1.1" })
    for (const name of target.startsWith("linux") ? [target, `${target}-musl`] : [target]) {
      assert.equal(root.overrides[`@anthropic-ai/claude-agent-sdk-${name}`], "file:./unused")
    }
    assert.deepEqual(JSON.parse(box.calls("npm-unused").join("")), { name: "unused", version: "0.0.0" })
    // npm finds the private Node, and none of the person's npm settings reach it.
    const [node] = box.trees("node")
    assert.ok(node.startsWith(`${nodeVersion}.`))
    assert.deepEqual(box.calls("npm-env"), [`${box.root}/node/${node}/bin/node`])

    assert.deepEqual(readdirSync(box.home), [".smthrs"])
    assert.deepEqual(readdirSync(box.root).sort(), [".smthrs-terminal", "bin", "cli", "node"])
    assert.ok(result.stdout.includes(`  Command  ${box.command}\n`))
    assert.ok(result.stdout.includes(`\n  ${quote(box.command)}\nAdd -c to continue the latest session there, or -r to pick one.\n`))
    const line = result.stdout.split("\n").find((text) => text.startsWith("  export PATH="))
    assert.equal(box.shell(`${line}\ncommand -v smthrs`).stdout, `${box.command}\n`)
  })
}

test("without a lockfile for this release, npm resolves the packages itself", posix, (t) => {
  const box = machine(t)
  const resolved = () => {
    assert.equal(box.calls("npm")[0], "install")
    assert.deepEqual(box.calls("npm-lock"), [])
    assert.deepEqual(JSON.parse(box.calls("npm-root").join("")).dependencies, { "@smthrs/cli": version, effect: "4.1.1" })
  }
  // The lockfile on main is for the release before or after this one.
  writeFileSync(join(box.dir, "lock.json"), lockfile.replaceAll(version, "0.0.1"))
  succeeds(box.install())
  resolved()
  // Same CLI release, but a stale lock would still break the first model request.
  const stale = JSON.parse(lockfile)
  stale.packages["node_modules/effect"].version = "4.2.2"
  writeFileSync(join(box.dir, "lock.json"), JSON.stringify(stale))
  succeeds(box.install(["repair"]))
  resolved()
  box.flag("no-lock")
  succeeds(box.install(["repair"]))
  resolved()
})

test("the lockfile covers this release on every platform, by hash, without a second Claude Code", () => {
  const { packages } = JSON.parse(lockfile)
  assert.deepEqual(packages[""].dependencies, { "@smthrs/cli": version, effect: "4.1.1" }, "run lock-terminal.mjs")
  assert.equal(packages["node_modules/@smthrs/cli"].version, version)
  // The public CLI declares a caret range starting at its own build version.
  // Recheck the pin whenever the daily refresh selects another release.
  const effect = packages["node_modules/effect"].version
  assert.equal(packages["node_modules/@smthrs/cli"].peerDependencies.effect, "^" + effect)
  assert.equal(effect, manifest(source).dependencies.effect)
  const unused = "node_modules/@anthropic-ai/claude-agent-sdk/unused"
  for (const [path, entry] of Object.entries(packages)) {
    if (path === "" || path === unused) continue
    if (entry.link) assert.equal(entry.resolved, unused, path)
    else {
      assert.ok(entry.resolved.startsWith("https://registry.npmjs.org/"), path)
      assert.match(entry.integrity, /^sha512-/, path)
    }
  }
  for (const target of ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64"]) {
    assert.ok(packages[`node_modules/@opentui/core-${target}`], target)
    assert.equal(packages[`node_modules/@anthropic-ai/claude-agent-sdk-${target}`].link, true, target)
  }
})

test("a machine without jj is told which flows need it, and one with jj is not", posix, (t) => {
  const box = machine(t)
  const without = box.install()
  succeeds(without)
  assert.match(without.stdout, /Flows that edit files need jj[^]*https:\/\/jj-vcs\.github\.io\//)
  assert.doesNotMatch(box.install([], { SMITHERS_JJ_PATH: "/opt/jj" }).stdout, /jj-vcs/)
  box.program(join(box.tools, "jj"), "exit 0")
  assert.doesNotMatch(box.install().stdout, /jj-vcs/)
})

test("explicit commands and scripts reach the CLI unchanged", posix, (t) => {
  const box = machine(t)
  box.release(bridged)
  for (const args of [
    ["runs", "list", "a b", ""], ["tui", "--approve", "deny"], ["tui", "-c"], ...shortcuts.map((flag) => [flag]), []
  ]) {
    assert.equal(box.smthrs(args).status, 7)
    assert.deepEqual(box.started(), [args])
  }
})

test("a bare command at a terminal opens the TUI and keeps a stricter approval", terminal, (t) => {
  const box = machine(t)
  box.release(bridged)
  const ask = ["tui", "--approve", "ask"]
  assert.deepEqual(box.terminal().started, [ask])
  assert.deepEqual(box.terminal([], { SMITHERS_TUI_APPROVE: "all" }).started, [ask])
  assert.deepEqual(box.terminal([], { SMITHERS_TUI_APPROVE: "deny" }).started, [["tui", "--approve", "deny"]])
  for (const args of [["tui"], ["tui", "--approve", "deny"], ["--help-me"], [""]]) {
    assert.deepEqual(box.terminal(args).started, [args])
  }
})

test("one lone session flag at a terminal continues or picks a session, with the same approval", terminal, (t) => {
  const box = machine(t)
  box.release(bridged)
  for (const flag of shortcuts) {
    assert.deepEqual(box.terminal([flag], { SMITHERS_TUI_APPROVE: "all" }).started, [["tui", "--approve", "ask", flag]])
    assert.deepEqual(box.terminal([flag], { SMITHERS_TUI_APPROVE: "deny" }).started, [["tui", "--approve", "deny", flag]])
  }
  for (const args of [
    ["tui", "-c"], ["tui", "--resume"], ["code", "-c"], ["-c", "-r"], ["-c", "my project"], ["-r", ""], ["-cr"], ["-c "],
    ["--continue=true"], ["-p"]
  ]) assert.deepEqual(box.terminal(args).started, [args])
})

/** The three ways to ask for one printed answer. */
const printing = (prompt) => [["-p", prompt], ["--print", prompt], [`--print=${prompt}`]]
const printed = (prompt) => ["tui", "--approve", "deny", `--print=${prompt}`]

test("a print prompt reaches the TUI as one literal argument, with every action denied", posix, (t) => {
  const box = machine(t)
  box.release(bridged)
  for (const prompt of [
    "Check math.js", "  two  spaces ", `it's "quoted"`, "$HOME $(echo no) `echo no` \\n *", "--approve all", "-c", "--help",
    "a=b", "two\nlines\n", ""
  ]) {
    for (const args of printing(prompt)) {
      for (const extra of [{}, { SMITHERS_TUI_APPROVE: "all" }]) {
        assert.equal(box.smthrs(args, extra).status, 7)
        assert.deepEqual(box.started(), [printed(prompt)], JSON.stringify([args, extra]))
      }
    }
  }
})

test("print with no prompt, with more arguments or after a command runs as typed", posix, (t) => {
  const box = machine(t)
  box.release(bridged)
  for (const args of [
    ["-p"], ["--print"], ["-pCheck"], ["--printer=x"], ["-p", "Check", "math.js"], ["-p", "Check", "--approve", "all"],
    ["--print", "Check", "-c"], ["--print=Check", "-c"], ["-c", "-p"], ["tui", "-p", "Check"], ["tui", "--print=Check"],
    ["tui", "--approve", "all", "--print=Check"]
  ]) {
    assert.equal(box.smthrs(args).status, 7)
    assert.deepEqual(box.started(), [args])
  }
})

test("a print prompt at a terminal never opens the menu", terminal, (t) => {
  const box = machine(t)
  box.release(bridged)
  signIns(box)
  for (const args of printing("Check $HOME math.js")) {
    const { screen, started, status } = box.terminal(args, { SMITHERS_TUI_APPROVE: "all" })
    assert.deepEqual([status, started], [7, [printed("Check $HOME math.js")]], screen)
  }
  box.flag("needs-model")
  for (const args of printing("Check math.js")) {
    const { screen, started, status } = box.terminal(args, {}, { typed: "1\n" })
    assert.deepEqual([status, started], [1, []], screen)
    assert.match(screen, /No model is available/)
    assert.doesNotMatch(screen, /Quit/)
  }
  assert.deepEqual(box.calls("logins"), [])
})

test("agents, CI and scripts are never asked to connect a model", terminal, (t) => {
  const box = machine(t)
  box.release(bridged)
  box.program(join(box.tools, "codex"), `echo "codex $*" >>"$LOG/logins"`)
  for (const extra of [
    { CI: "true" }, { SMITHERS_DELEGATE_ACT: "agent" }, { TERM: "dumb" }, { CLAUDECODE: "1" }, { CODEX_THREAD_ID: "id" },
    { GEMINI_CLI: "1" }, { SMITHERS_AUDIENCE: "agent" }
  ]) {
    for (const args of [[], ["-c"], ["-r"]]) {
      assert.deepEqual(box.terminal(args, extra).started, [args], JSON.stringify([args, extra]))
    }
  }
  for (const redirect of [" </dev/null", " >/dev/null"]) {
    for (const args of [[], ["-c"], ["-r"]]) {
      assert.deepEqual(box.terminal(args, {}, { redirect }).started, [args], JSON.stringify([args, redirect]))
    }
  }

  // The same refusal that starts the menu for a person ends an explicit command.
  box.flag("needs-model")
  for (const args of [["tui"], ["tui", "--approve", "ask"], ["tui", "-c"], ["tui", "-r"], ["-c", "-r"]]) {
    const { status, screen } = box.terminal(args, {}, { typed: "1\n" })
    assert.equal(status, 1)
    assert.match(screen, /No model is available/)
    assert.doesNotMatch(screen, /Quit/)
  }
  assert.deepEqual(box.calls("logins"), [])
})

const signIns = (box) => {
  box.program(join(box.tools, "codex"), `echo "codex $*" >>"$LOG/logins"
mkdir -p "$HOME/.codex"
echo '{"tokens": {"access_token": "fixture-token"}}' >"$HOME/.codex/auth.json"`)
  box.program(join(box.tools, "claude"), `case "$*" in
  "auth status") if [ -e "$HOME/claude-login" ]; then echo '{"loggedIn": true, "authMethod": "claude.ai"}'
    else echo '{"loggedIn": false, "authMethod": "none"}'; exit 1; fi ;;
  *) echo "claude $*" >>"$LOG/logins"; : >"$HOME/claude-login" ;;
esac`)
}

/** A machine where 1.0.0-rc.29 finds no model. */
const unconnected = (t) => {
  const box = machine(t)
  box.release(bridged)
  box.flag("needs-model")
  return box
}

test("with no model, a person signs in to ChatGPT and the session starts in the same terminal", terminal, (t) => {
  const box = unconnected(t)
  signIns(box)
  const { screen, started, status } = box.terminal([], { SMITHERS_TUI_APPROVE: "deny" }, { typed: "9\n1\n" })
  assert.match(screen, /1 {2}Sign in to ChatGPT and use it for this session \(codex login\)/)
  assert.match(screen, /2 {2}Sign in to Claude \(claude auth login\)/)
  assert.match(screen, /Type a number from the list, or q\./)
  assert.match(screen, /export SMITHERS_OPENAI_AUTH=chatgpt/)
  assert.doesNotMatch(screen, /fixture-token/)
  assert.equal(status, 7)
  assert.deepEqual(started, [["tui", "--approve", "deny"]])
  assert.deepEqual(box.calls("logins"), ["codex login"])
  // The session opts in, and its stderr is the terminal, which its editor needs.
  assert.deepEqual(box.calls("session"), [`["chatgpt",true]`])

  // The opt-in lasted for that session. A saved login is offered, not used unasked.
  const again = box.terminal([], {}, { typed: "q\n" })
  assert.match(again.screen, /1 {2}Use the ChatGPT login saved in Codex for this session/)
  assert.deepEqual([again.status, again.started], [0, []])
  assert.deepEqual(box.terminal([], {}, { typed: "1\n" }).started, [["tui", "--approve", "ask"]])
  assert.deepEqual(box.calls("logins"), ["codex login"])
})

test("with no model, a person signs in to Claude, and the next start needs no menu", terminal, (t) => {
  const box = unconnected(t)
  signIns(box)
  const ask = ["tui", "--approve", "ask"]
  const { screen, started } = box.terminal([], {}, { typed: "2\n" })
  assert.doesNotMatch(screen, /SMITHERS_OPENAI_AUTH/)
  assert.deepEqual(started, [ask])
  assert.deepEqual(box.calls("logins"), ["claude auth login"])
  const next = box.terminal()
  assert.doesNotMatch(next.screen, /Quit/)
  assert.deepEqual(next.started, [ask])
  assert.deepEqual(box.calls("session"), ["[null,true]", "[null,true]"])
})

test("a sign-in that is cancelled or saves no usable login returns to the menu", terminal, (t) => {
  const box = unconnected(t)
  const codex = join(box.tools, "codex")
  // Ctrl+C reaches every process on the terminal, the menu included.
  box.program(codex, "kill -INT 0\nexit 130")
  const cancelled = box.terminal([], {}, { typed: "1\nq\n" })
  assert.match(cancelled.screen, /codex login did not finish\./)
  assert.deepEqual([cancelled.status, cancelled.started], [0, []])

  box.program(codex, `mkdir -p "$HOME/.codex"; echo '{"OPENAI_API_KEY": "fixture-key", "tokens": null}' >"$HOME/.codex/auth.json"`)
  const keyed = box.terminal([], { SSH_CONNECTION: "192.0.2.1 50000 192.0.2.2 22" }, { typed: "1\nq\n" })
  assert.match(keyed.screen, /codex login --device-auth finished, but smthrs found no subscription login\./)
  assert.doesNotMatch(keyed.screen, /fixture-key|export SMITHERS_OPENAI_AUTH/)
  assert.deepEqual([keyed.status, keyed.started], [0, []])
})

test("with no sign-in tool, a person is told what to install and can quit", terminal, (t) => {
  const box = unconnected(t)
  const { screen, started, status } = box.terminal([], {}, { typed: "\n9\nq\n" })
  for (const text of ["developers.openai.com/codex", "code.claude.com", "1  Use an OpenAI API key", "2  Use an Anthropic API key"]) {
    assert.ok(screen.includes(text), text)
  }
  assert.equal(screen.split("Type a number from the list, or q.").length, 3)
  assert.deepEqual([status, started], [0, []])
  assert.deepEqual(box.terminal([], { OPENAI_API_KEY: "fixture-key" }).started, [["tui", "--approve", "ask"]])
})

const openaiKey = "sk-proj-synthetic_1", anthropicKey = "sk-ant-synthetic-2"

test("a key typed at the menu is hidden, starts that session and is kept nowhere", terminal, (t) => {
  for (const [choice, key, held] of [["1", openaiKey, [openaiKey, null]], ["2", anthropicKey, [null, anthropicKey]]]) {
    const box = unconnected(t)
    const { screen, started, status } = box.terminal([], {}, { typed: `${choice}\n`, hidden: `${key}\n` })
    assert.deepEqual([status, started], [7, [["tui", "--approve", "ask"]]], screen)
    assert.doesNotMatch(screen, /synthetic/)
    assert.match(screen, /Commands the agent runs can read it/)
    assert.deepEqual(box.calls("keys").map((line) => JSON.parse(line)), [held])
    assert.equal(box.shell(`grep -r synthetic ${quote(box.home)}`).stdout, "")
    // The next start asks again.
    assert.match(box.terminal([], {}, { typed: "q\n" }).screen, /Use an OpenAI API key/)
  }
})

test("after a session on a typed key, each session flag opens the menu and starts what it named", terminal, (t) => {
  const box = unconnected(t)
  const key = { typed: "1\n", hidden: `${openaiKey}\n` }
  assert.deepEqual(box.terminal([], {}, key).started, [["tui", "--approve", "ask"]])
  for (const flag of shortcuts) {
    const { screen, started, status } = box.terminal([flag], { SMITHERS_TUI_APPROVE: "deny" }, key)
    assert.match(screen, /No model is connected yet\./)
    assert.doesNotMatch(screen, /synthetic/)
    assert.deepEqual([status, started], [7, [["tui", "--approve", "deny", flag]]], screen)
    assert.deepEqual(box.terminal([flag], {}, { typed: "q\n" }).started, [])
  }
  assert.equal(box.shell(`grep -r synthetic ${quote(box.home)}`).stdout, "")
})

test("a session flag survives a sign-in that did not finish", terminal, (t) => {
  const box = unconnected(t), login = join(box.home, "claude-login")
  signIns(box)
  box.program(join(box.tools, "codex"), "exit 1")
  for (const flag of shortcuts) {
    const session = ["tui", "--approve", "ask", flag]
    const { screen, started } = box.terminal([flag], {}, { typed: "1\n2\n" })
    assert.match(screen, /codex login did not finish\./)
    assert.deepEqual(started, [session], screen)
    // Once signed in, the same flag needs no menu.
    const next = box.terminal([flag])
    assert.doesNotMatch(next.screen, /Quit/)
    assert.deepEqual(next.started, [session])
    rmSync(login)
  }
})

test("a session flag reaches a release that finds a model the command did not", terminal, (t) => {
  const box = unconnected(t)
  // The stub accepts this login, and without `claude` on PATH the command cannot see it.
  writeFileSync(join(box.home, "claude-login"), "")
  for (const args of [[], ["-c"], ["-r"]]) {
    const { screen, started, status } = box.terminal(args)
    assert.doesNotMatch(screen, /Quit/)
    assert.deepEqual([status, started], [7, [["tui", "--approve", "ask", ...args]]])
  }
})

test("a key for another provider, an empty line or a terminal that echoes uses no key", terminal, (t) => {
  const box = unconnected(t)
  for (const [choice, key, message] of [
    ["1", anthropicKey, "That is not an OpenAI API key"], ["2", openaiKey, "That is not an Anthropic API key"],
    ["1", "sk-or-synthetic", "That is not an OpenAI API key"], ["1", "sk-synthetic;id", "That is not an OpenAI API key"],
    ["1", "", "No key was used."]
  ]) {
    const { screen, started, status } = box.terminal([], {}, { typed: `${choice}\n`, hidden: `${key}\nq\n` })
    assert.ok(screen.includes(message), screen)
    assert.doesNotMatch(screen, /synthetic/)
    assert.deepEqual([status, started], [0, []])
  }
  box.flag("no-stty")
  const { screen, started } = box.terminal([], {}, { typed: "1\nq\n" })
  assert.match(screen, /cannot hide what you type\. Set OPENAI_API_KEY/)
  assert.deepEqual(started, [])
})

test("Ctrl+C at the key prompt ends the command with the echo back on", terminal, (t) => {
  const box = unconnected(t)
  const { screen, started } = box.terminal([], {}, { typed: "1\n", hidden: "sk-synthetic\u0003" })
  assert.doesNotMatch(screen, /synthetic/)
  assert.deepEqual(started, [])
  assert.ok(existsSync(join(box.log, "restored")))
})

test("any other failure is shown once and ends the command", terminal, (t) => {
  const box = unconnected(t)
  signIns(box)
  box.flag("broken", "The TUI is missing from this installation")
  const { screen, status } = box.terminal([], {}, { typed: "1\n" })
  assert.equal(status, 1)
  assert.equal(screen.split("The TUI is missing from this installation").length, 2)
  assert.doesNotMatch(screen, /Quit/)
  assert.deepEqual(box.calls("refused"), ["refused"])
  assert.deepEqual(box.calls("logins"), [])
})

test("a later release gets the bare command, session and print flags as typed and connects a model itself", terminal, (t) => {
  const box = machine(t)
  box.release("1.0.0-rc.30")
  signIns(box)
  for (const args of [[], ...shortcuts.map((flag) => [flag]), ...printing("Check math.js")]) assert.deepEqual(box.terminal(args).started, [args])
  box.flag("needs-model")
  const { screen, status } = box.terminal([], {}, { typed: "1\n" })
  assert.equal(status, 1)
  assert.doesNotMatch(screen, /Quit/)
  assert.deepEqual(box.calls("logins"), [])
})

test("a download that does not match the shipped digest is never unpacked", posix, (t) => {
  const box = machine(t)
  box.program(join(box.tools, "tar"), `echo ran >>"$LOG/tar"`)
  fails(box.install([], {}, source), /SHA-256/)
  assert.deepEqual(box.calls("tar"), [])
  assert.deepEqual(box.calls("npm"), [])
  assert.deepEqual(readdirSync(box.root), [".smthrs-terminal"])
})

test("a machine that cannot check the download is told before it downloads", posix, (t) => {
  const box = machine(t)
  rmSync(join(box.tools, box.digester))
  fails(box.install(), /needs sha256sum or shasum/)
  assert.deepEqual(box.calls("curl"), [])
})

test("running it again replaces a same-version installation with the old peer dependencies", posix, (t) => {
  const box = machine(t)
  succeeds(box.install())
  const [first] = box.trees("cli")
  const old = manifest(source)
  delete old.dependencies.effect
  writeFileSync(join(box.root, "cli", first, "package.json"), JSON.stringify(old))
  succeeds(box.install())
  assert.ok(box.trees("cli").some((name) => name !== first))
  assert.equal(box.calls("lock").length, 2)
})

test("running it again needs no network", posix, (t) => {
  const box = machine(t)
  succeeds(box.install())
  const trees = [box.trees("cli"), box.trees("node")]
  for (const name of ["curl", "npm"]) rmSync(join(box.log, name))
  const again = box.install([], { PATH: `${box.root}/bin:${box.tools}` })
  succeeds(again)
  assert.ok(again.stdout.includes("\n  smthrs\nAdd -c to continue the latest session there, or -r to pick one.\n"))
  assert.doesNotMatch(again.stdout, /export PATH/)
  assert.deepEqual([...box.calls("curl"), ...box.calls("npm")], [])
  assert.deepEqual([box.trees("cli"), box.trees("node")], trees)
})

test("an upgrade replaces the release only after the new one starts", posix, (t) => {
  const box = machine(t), next = "99.0.0"
  succeeds(box.install())
  const upgrade = () => box.install([], {}, box.pinned(next))
  const installed = (number) => {
    assert.equal(box.smthrs(["--version"]).stdout, `${number}\n`)
    const trees = box.trees("cli")
    assert.equal(trees.length, 1)
    assert.ok(trees[0].startsWith(`${number}.`))
    assert.ok(!existsSync(join(box.root, ".smthrs-lock")))
  }
  box.flag("npm-fails")
  fails(upgrade(), /npm could not install/)
  installed(version)
  rmSync(join(box.log, "npm-fails"))
  // npm still serves the old build here, so the version check must refuse it.
  fails(upgrade(), /does not start here/)
  installed(version)
  box.publish(next)
  succeeds(upgrade())
  installed(next)
  assert.equal(box.calls("curl").length, 1, "an upgrade reuses the private Node")
})

test("an upgrade downloads Node again when the private one has lost npm", posix, (t) => {
  const box = machine(t)
  succeeds(box.install())
  const [old] = box.trees("node")
  rmSync(join(box.root, "node", old, "bin/npm"))
  box.release("99.0.0")
  assert.equal(box.calls("curl").length, 2)
  assert.equal(box.trees("node").length, 1)
  assert.notEqual(box.trees("node")[0], old)
  assert.equal(box.smthrs(["--version"]).stdout, "99.0.0\n")
})

test("a damaged install prints the command that repairs it", posix, (t) => {
  const box = machine(t)
  succeeds(box.install())
  rmSync(join(box.root, "cli"), { recursive: true })
  const broken = box.smthrs(["runs", "list"])
  fails(broken, /missing files/)
  assert.deepEqual(box.started(), [])
  // The printed command names this install, whatever HOME is when it runs.
  succeeds(box.shell(broken.stderr.trim().split("\n").at(-1), { HOME: box.dir }))
  assert.equal(box.smthrs(["--version"]).stdout, `${version}\n`)
})

test("repair rebuilds everything, and a failed repair leaves the working release alone", posix, (t) => {
  const box = machine(t)
  succeeds(box.install())
  const before = box.trees("cli"), command = readFileSync(box.command, "utf8")
  box.flag("npm-fails")
  fails(box.install(["repair"]), /npm could not install/)
  assert.deepEqual(box.trees("cli"), before)
  assert.equal(readFileSync(box.command, "utf8"), command)
  assert.equal(box.smthrs(["--version"]).stdout, `${version}\n`)

  rmSync(join(box.log, "npm-fails"))
  succeeds(box.install(["repair"]))
  assert.equal(box.calls("curl").length, 3, "repair does not trust the files already there")
  assert.equal(box.trees("cli").length, 1)
  assert.notDeepEqual(box.trees("cli"), before)
  assert.equal(box.trees("node").length, 1)
  assert.equal(box.smthrs(["--version"]).stdout, `${version}\n`)
})

test("nothing else can install, repair or uninstall while an install runs", posix, (t) => {
  const box = machine(t)
  box.flag("during-npm", `for action in install repair uninstall; do
  sh "$INSTALLER" $action >>"$LOG/rivals" 2>&1 && echo "$action ran" >>"$LOG/rivals"
done`)
  succeeds(box.install())
  const rivals = box.calls("rivals")
  assert.equal(rivals.length, 3, rivals.join("\n"))
  for (const line of rivals) assert.match(line, /Another install, repair or uninstall is using/)
  assert.equal(box.smthrs(["--version"]).stdout, `${version}\n`)
  assert.deepEqual([box.trees("cli").length, box.trees("node").length], [1, 1])
})

test("a stopped upgrade cleans up after itself", posix, (t) => {
  const box = machine(t)
  succeeds(box.install())
  const before = box.trees("cli")
  box.publish("99.0.0")
  box.flag("during-npm", "kill -TERM $PPID")
  assert.equal(box.install([], {}, box.pinned("99.0.0")).status, 143)
  assert.deepEqual(box.trees("cli"), before)
  assert.deepEqual(readdirSync(box.root).sort(), [".smthrs-terminal", "bin", "cli", "node"])
  assert.equal(box.smthrs(["--version"]).stdout, `${version}\n`)
})

test("a killed upgrade leaves the old release working and says how to go on", posix, (t) => {
  const box = machine(t)
  succeeds(box.install())
  box.publish("99.0.0")
  box.flag("during-npm", "kill -KILL $PPID")
  assert.equal(box.install([], {}, box.pinned("99.0.0")).signal, "SIGKILL")
  assert.equal(box.smthrs(["--version"]).stdout, `${version}\n`)
  assert.equal(box.trees("cli").length, 2)

  const refused = box.install([], {}, box.pinned("99.0.0"))
  fails(refused, /If none is running, one was killed/)
  succeeds(box.shell(refused.stderr.slice(refused.stderr.indexOf("rmdir "))))
  box.release("99.0.0")
  // The tree the killed upgrade left was never finished, so it is deleted and not used.
  assert.equal(box.trees("cli").length, 1)
  assert.equal(box.smthrs(["--version"]).stdout, "99.0.0\n")
})

test("files the installer did not create are never replaced or removed", posix, (t) => {
  const box = machine(t), notes = join(box.root, "notes")
  mkdirSync(join(box.root, "bin"), { recursive: true })
  writeFileSync(notes, "mine")
  fails(box.install(), /did not create/)
  fails(box.install(["repair"]), /did not create/)
  fails(box.install(["uninstall"]), /no install/)
  assert.deepEqual(readdirSync(box.root).sort(), ["bin", "notes"])
  rmSync(box.root, { recursive: true })

  succeeds(box.install())
  const mine = [notes, join(box.root, "cli/notes/todo"), join(box.root, "node/my-tools/run")]
  for (const path of mine) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, "mine")
  }
  box.release("99.0.0")
  succeeds(box.install(["repair"], {}, box.pinned("99.0.0")))
  succeeds(box.install(["uninstall"]))
  for (const path of mine) assert.equal(readFileSync(path, "utf8"), "mine")
  assert.deepEqual(readdirSync(box.root).sort(), [".smthrs-terminal", "cli", "node", "notes"])
  assert.deepEqual([box.trees("cli"), box.trees("node")], [["notes"], ["my-tools"]])

  for (const name of ["notes", "cli/notes", "node/my-tools"]) rmSync(join(box.root, name), { recursive: true })
  succeeds(box.install(["uninstall"]))
  assert.deepEqual(readdirSync(box.home), [])
})

test("no action replaces another file or directory at the command path", posix, (t) => {
  const box = machine(t)
  succeeds(box.install())
  writeFileSync(join(box.root, "notes"), "keep")
  succeeds(box.install(["uninstall"]))
  mkdirSync(dirname(box.command), { recursive: true })
  for (const kind of ["file", "directory"]) {
    if (kind === "directory") mkdirSync(box.command)
    else writeFileSync(box.command, "#!/bin/sh\necho mine\n")
    for (const action of ["install", "repair", "uninstall"]) {
      fails(box.install([action]), /not the installed command/)
      if (kind === "directory") assert.deepEqual(readdirSync(box.command), [])
      else assert.equal(readFileSync(box.command, "utf8"), "#!/bin/sh\necho mine\n")
    }
    rmSync(box.command, { recursive: true })
  }
})

test("no action follows a symbolic link out of the install directory", posix, (t) => {
  const box = machine(t), outside = join(box.dir, "outside")
  succeeds(box.install())
  for (const name of ["", "bin", "cli", "node"]) {
    const path = join(box.root, name)
    renameSync(path, outside)
    symlinkSync(outside, path)
    const before = readdirSync(outside)
    for (const action of ["install", "repair", "uninstall"]) fails(box.install([action]), /is a symbolic link/)
    assert.deepEqual(readdirSync(outside), before, name)
    rmSync(path)
    renameSync(outside, path)
  }
  assert.equal(box.smthrs(["--version"]).stdout, `${version}\n`)
})

test("a supported Node with npm on PATH is used instead of a download", posix, (t) => {
  const box = machine(t), bin = join(box.dir, "system node/bin"), PATH = `${bin}:${box.tools}`
  box.runtime(bin, "26.4.0")
  const result = box.install([], { PATH, FACTS: `26.4.0 linux-x64 ${bin}/node` })
  succeeds(result)
  assert.deepEqual(box.calls("curl"), [])
  assert.ok(result.stdout.includes(`  Node     ${bin}/node\n`))
  assert.ok(!existsSync(join(box.root, "node")))
  // The command keeps working where that Node is not on PATH, and says so once it is gone.
  assert.equal(box.smthrs(["--version"]).stdout, `${version}\n`)
  rmSync(bin, { recursive: true })
  fails(box.smthrs(["--version"]), /Repair it with/)
})

test("an unsuitable Node on PATH is ignored", posix, (t) => {
  const box = machine(t), bin = join(box.dir, "system/bin"), PATH = `${bin}:${box.tools}`
  box.runtime(bin, "26.4.0")
  const unsuitable = {
    "too old for the terminal": `22.19.0 linux-x64 ${bin}/node`,
    "just too old": `26.3.9 linux-x64 ${bin}/node`,
    "an untested major version": `27.4.0 linux-x64 ${bin}/node`,
    "another processor": `26.15.1 linux-arm64 ${bin}/node`,
    "no npm beside it": `26.15.1 linux-x64 ${box.dir}/node`
  }
  for (const [reason, FACTS] of Object.entries(unsuitable)) {
    const result = box.install([], { PATH, FACTS })
    succeeds(result)
    const [node] = box.trees("node")
    assert.ok(result.stdout.includes(`  Node     ${box.root}/node/${node}/bin/node\n`), reason)
    rmSync(box.root, { recursive: true })
  }
  assert.equal(box.calls("curl").length, Object.keys(unsuitable).length)
})

test("a refused or incomplete run changes nothing", posix, (t) => {
  const box = machine(t, { system: "FreeBSD", cpu: "amd64" })
  fails(box.install(), /FreeBSD amd64 is not supported/)
  fails(box.install(["remove"]), /Unknown action: remove/)
  for (const SMTHRS_INSTALL_DIR of ["relative", "/"]) fails(box.install([], { SMTHRS_INSTALL_DIR }), /absolute path/)
  succeeds(box.install([], {}, source.slice(0, source.lastIndexOf('main "$@"'))))
  assert.deepEqual(readdirSync(box.home), [])
  assert.deepEqual(box.calls("curl"), [])
})

test("install and start opens the original project after unlocking, retaining stricter approvals", terminal, (t) => {
  const box = machine(t)
  // The pinned release opens a session and applies the approval setting itself.
  assert.deepEqual(box.terminal("start").started, [[]])
  assert.deepEqual(box.calls("cwd"), [realpathSync(box.dir)])
  assert.equal(existsSync(join(box.root, ".smthrs-lock")), false)
  assert.deepEqual(box.terminal("start", { SMITHERS_TUI_APPROVE: "deny" }).started, [[]])
  assert.deepEqual(box.calls("approve"), ["unset", "deny"])
  assert.equal(box.calls("curl").length, 1)
})

/** Runs `setup` for a person whose shell is zsh, unless the test says otherwise. */
const setupRelease = (box, number) => {
  box.publish(number)
  writeFileSync(join(box.dir, "installer.sh"), box.pinned(number))
}
const setUp = (box, typed, extra = {}) => box.terminal("setup", { SHELL: "/bin/zsh", ...extra }, { typed })
const pathLine = (box) => `export PATH=${quote(join(box.root, "bin"))}:"$PATH"`
const profileText = (box) => `\n# Added by the smthrs installer\n${pathLine(box)}\n`

test("setup adds the PATH line on a yes, then opens the project with workspace tools", terminal, (t) => {
  const box = machine(t), profile = join(box.home, ".zshrc")
  setupRelease(box, "1.0.0-rc.31")
  // A last line without a newline must not swallow the new one.
  writeFileSync(profile, "alias mine=true")
  const { screen, started, status } = setUp(box, "y\n1\n")
  assert.deepEqual([status, started], [7, [["code", "--plugin", "workspace"]]], screen)
  assert.ok(screen.includes(`add this line to ${profile}:\n  ${pathLine(box)}\n`), screen)
  assert.ok(screen.includes(`Open Smithers in ${box.dir}?`), screen)
  assert.match(screen, /asks before edits and commands/)
  assert.deepEqual(box.calls("cwd"), [box.dir])
  assert.equal(existsSync(join(box.root, ".smthrs-lock")), false)
  assert.equal(readFileSync(profile, "utf8"), `alias mine=true${profileText(box)}`)
  assert.equal(box.shell(`. ${quote(profile)}\ncommand -v smthrs`).stdout, `${box.command}\n`)

  // A second run finds the line and does not ask again.
  const again = setUp(box, "q\n")
  assert.deepEqual([again.status, again.started], [0, []], again.screen)
  assert.match(again.screen, /already puts smthrs on your PATH/)
  assert.equal(readFileSync(profile, "utf8"), `alias mine=true${profileText(box)}`)
})

test("setup changes no profile and opens nothing until a person says so", terminal, (t) => {
  const box = machine(t)
  setupRelease(box, "1.0.0-rc.31")
  for (const answer of ["", "n", "maybe"]) {
    const { screen, started, status } = setUp(box, `${answer}\n\n9\nq\n`)
    assert.deepEqual([status, started], [0, []], screen)
    assert.match(screen, /Your profile is unchanged/)
    assert.equal(screen.split("Type 1, 2 or q.").length, 3, screen)
    assert.ok(screen.includes(`From a project directory, run:\n  ${quote(box.command)}\n`), screen)
    assert.deepEqual(readdirSync(box.home), [".smthrs"])
  }
})

test("setup opens chat without workspace tools, and keeps a stricter approval", terminal, (t) => {
  const box = machine(t)
  setupRelease(box, "1.0.0-rc.31")
  const chat = setUp(box, "n\n2\n")
  assert.match(chat.screen, /Chat only: the model can't read files or run commands/)
  assert.deepEqual(chat.started, [[]])
  const denied = setUp(box, "n\n1\n", { SMITHERS_TUI_APPROVE: "deny" })
  assert.match(denied.screen, /edits and commands stay denied/)
  assert.doesNotMatch(denied.screen, /asks before edits/)
  assert.deepEqual(denied.started, [["code", "--plugin", "workspace"]])
  assert.deepEqual(box.calls("approve"), ["unset", "deny"])
})

test("setup on the preceding release opens code without promising a sandbox", terminal, (t) => {
  const box = machine(t)
  setupRelease(box, "1.0.0-rc.30")
  const { screen, started } = setUp(box, "n\n2\n1\n")
  assert.doesNotMatch(screen, /Chat only/)
  assert.deepEqual(started, [["code"]])
})

test("setup does not describe a configured cloud workspace as chat only", terminal, (t) => {
  const box = machine(t)
  setupRelease(box, "1.0.0-rc.31")
  const { screen, started } = setUp(box, "n\n2\nq\n", { SMITHERS_BOX: "test/work/id" })
  assert.doesNotMatch(screen, /Chat only/)
  assert.deepEqual(started, [])
})

test("setup does not ask about a PATH that already has the command, and names one it would replace", terminal, (t) => {
  const box = machine(t), other = join(box.dir, "other")
  const { screen, status } = setUp(box, "q\n", { PATH: `${box.root}/bin:${box.tools}` })
  assert.equal(status, 0, screen)
  assert.doesNotMatch(screen, /Add it now|export PATH/)
  box.program(join(other, "smthrs"), "exit 0")
  const replaced = setUp(box, "n\nq\n", { PATH: `${other}:${box.tools}` })
  assert.ok(replaced.screen.includes(`instead of ${other}/smthrs.`), replaced.screen)
})

test("setup picks the profile that zsh or bash reads in a new terminal", terminal, (t) => {
  const linux = machine(t)
  setUp(linux, "y\nq\n", { SHELL: "/usr/bin/bash" })
  assert.equal(readFileSync(join(linux.home, ".bashrc"), "utf8"), profileText(linux))
  const dots = join(linux.dir, "dots")
  mkdirSync(dots)
  setUp(linux, "y\nq\n", { ZDOTDIR: dots })
  assert.equal(readFileSync(join(dots, ".zshrc"), "utf8"), profileText(linux))

  const mac = machine(t, { system: "Darwin", cpu: "arm64", target: "darwin-arm64" }), bash = { SHELL: "/bin/bash" }
  // A new .bash_profile would stop bash reading this file.
  writeFileSync(join(mac.home, ".profile"), "")
  setUp(mac, "y\nq\n", bash)
  assert.equal(readFileSync(join(mac.home, ".profile"), "utf8"), profileText(mac))
  assert.equal(existsSync(join(mac.home, ".bash_profile")), false)
  rmSync(join(mac.home, ".profile"))
  setUp(mac, "y\nq\n", bash)
  assert.equal(readFileSync(join(mac.home, ".bash_profile"), "utf8"), profileText(mac))
})

test("setup prints a line to copy when it cannot edit the profile safely", terminal, (t) => {
  const box = machine(t), profile = join(box.home, ".zshrc"), linked = join(box.dir, "dotfiles-zshrc")
  const copies = (extra, text) => {
    const { screen, started, status } = setUp(box, "q\n", extra)
    assert.deepEqual([status, started], [0, []], screen)
    assert.doesNotMatch(screen, /Add it now/)
    assert.ok(screen.includes(text), screen)
  }
  writeFileSync(linked, "mine\n")
  symlinkSync(linked, profile)
  copies({}, `  ${pathLine(box)}\n`)
  assert.equal(readFileSync(linked, "utf8"), "mine\n")
  rmSync(profile)
  mkdirSync(profile)
  copies({}, `  ${pathLine(box)}\n`)
  assert.deepEqual(readdirSync(profile), [])
  rmSync(profile, { recursive: true })
  copies({ ZDOTDIR: join(box.dir, "missing") }, `  ${pathLine(box)}\n`)
  copies({ SHELL: "/bin/sh" }, `  ${pathLine(box)}\n`)
  copies({ SHELL: "/usr/bin/fish" }, `  fish_add_path ${quote(join(box.root, "bin"))}\n`)
  const absent = join(box.dir, "uninstalled shell", "fish")
  assert.equal(existsSync(absent), false)
  copies({ SHELL: absent }, `  fish_add_path ${quote(join(box.root, "bin"))}\n`)
  assert.deepEqual(readdirSync(box.home), [".smthrs"])
})

test("setup refuses a pipe, CI and coding agents before it installs anything", terminal, (t) => {
  const box = machine(t)
  fails(box.install(["setup"]), /Use setup from an interactive terminal/)
  for (const extra of [
    { CI: "true" }, { GITHUB_ACTIONS: "true" }, { CLAUDECODE: "1" }, { CODEX_THREAD_ID: "id" }, { PI_SESSION_ID: "id" },
    { SMITHERS_DELEGATE_ACT: "agent" }, { SMITHERS_AUDIENCE: "agent" }, { TERM: "dumb" }
  ]) {
    const { screen, started, status } = setUp(box, "y\n1\n", extra)
    assert.deepEqual([status, started], [1, []], JSON.stringify(extra) + screen)
    assert.match(screen, /Use setup from an interactive terminal/)
  }
  assert.deepEqual(readdirSync(box.home), [])
  assert.deepEqual(box.calls("curl"), [])
})

test("a plain install at a terminal asks nothing and opens nothing", terminal, (t) => {
  const box = machine(t)
  const { screen, started, status } = box.terminal("install", { SHELL: "/bin/zsh" }, { typed: "y\n1\n" })
  assert.deepEqual([status, started], [0, []], screen)
  assert.doesNotMatch(screen, /Add it now|Open Smithers in/)
  assert.deepEqual(readdirSync(box.home), [".smthrs"])
})

test("start never reads a prompt from a pipe or launches in CI", posix, (t) => {
  const box = machine(t)
  fails(box.install(["start"]), /interactive terminal/)
  assert.deepEqual(box.calls("curl"), [])
  assert.deepEqual(box.started(), [])
})

test("npm resolves file overrides when the home directory has a symlinked parent", posix, (t) => {
  const box = machine(t)
  const alias = join(box.dir, "linked home")
  symlinkSync(box.home, alias)
  succeeds(box.install([], { HOME: alias }))
  const args = box.calls("npm")
  assert.equal(args[0], "ci")
  assert.equal(args[args.indexOf("--prefix") + 1], join(box.root, "cli", box.trees("cli")[0]))
})

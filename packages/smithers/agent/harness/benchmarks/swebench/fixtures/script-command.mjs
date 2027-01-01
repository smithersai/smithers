import { execFileSync, spawnSync } from "node:child_process"

// Windows cannot start a .sh file as a native executable. Pass the path
// and each argument separately to Git Bash. On POSIX, exercise the script's
// real shebang and executable bit, just as the benchmark drivers do.
export const scriptCommand = (file, args, platform = process.platform) =>
  platform === "win32" ? ["bash", [file.replaceAll("\\", "/"), ...args]] : [file, args]

// Windows has one command line, not an argv. Node quotes an argument only for a
// space, a tab or a double quote, and MSYS splits what is unquoted at CR and LF
// too, so "A=1\nB=2" arrives as two arguments and "r1\n" as "r1". Carry such
// arguments in the environment and let Bash, which execs with a real argv, pass
// them on unchanged.
export const spawnBashSync = (args, options = {}, platform = process.platform) => {
  if (platform !== "win32" || !args.some((arg) => /[\r\n]/u.test(arg))) return spawnSync("bash", args, options)
  const carried = Object.fromEntries(args.map((arg, index) => [`FIXTURE_ARG_${index}`, arg]))
  const argv = Object.keys(carried).map((name) => `"$${name}"`).join(" ")
  return spawnSync("bash", ["-c", `exec "$BASH" ${argv}`], {
    ...options,
    env: { ...(options.env ?? process.env), ...carried }
  })
}

export const spawnScriptSync = (file, args, options) => {
  const [command, argv] = scriptCommand(file, args)
  return command === "bash" ? spawnBashSync(argv, options) : spawnSync(command, argv, options)
}

// A path as Bash spells it: Git Bash prints D:\a\rig as /d/a/rig.
export const shellPath = (path) =>
  process.platform === "win32"
    ? execFileSync("bash", ["-c", "cygpath -u \"$1\"", "cygpath", path.replaceAll("\\", "/")], { encoding: "utf8" })
      .replace(/\r?\n$/u, "")
    : path

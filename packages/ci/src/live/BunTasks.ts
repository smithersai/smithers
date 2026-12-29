/**
 * Executable declaration template for a Bun workspace.
 * @since 1.0.0
 */

/**
 * Workspace declaration evaluated only by the build CLI in a trusted project.
 * @category templates
 * @since 1.0.0
 */
export const graph = String.raw`import { existsSync, globSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { Smithers as S } from "@smthrs/targets";

const root = join(import.meta.dirname, "..");
const read = (path: string) => JSON.parse(readFileSync(join(root, path), "utf8"));
const manifest = read("package.json");
const members: string[] = manifest.workspaces;
if (members.some(dir => dir.startsWith("/") || dir.includes("..") || dir.includes("\\"))) {
  throw new Error("Expected repository-relative workspace members");
}
const packages = globSync(members.map((dir: string) => dir + "/package.json"), {
  cwd: root, exclude: ["**/node_modules/**"],
}).sort().map(path => ({ ...read(path), dir: dirname(path) }));
const byName = new Map(packages.map(pkg => [pkg.name, pkg] as const));
const dirs = packages.map(pkg => pkg.dir.replaceAll("/", "_"));
if (new Set(dirs).size !== dirs.length) throw new Error("Duplicate workspace label");
if (!packages.length || byName.size !== packages.length) throw new Error("Missing or duplicate workspace packages");

type Task = ReturnType<typeof S.Shell.Build> | ReturnType<typeof S.Shell.Test>;
const tasks: Record<string, Task> = {};
// A glob holds no file of another package, and this file is one: a group reads from the directory it names.
const files: Record<string, ReturnType<typeof S.Filegroup>> = {};
const label = (dir: string, task: string) => task.replaceAll(":", "_") + "_" + dir.replaceAll("/", "_");
const group = (data: Task[]) => S.Shell.Build({ shell: ":", cache: false, sandbox: "none", data });
const active = new Set<string>();
const tools = [S.Host.bin("node"), S.Host.bin("bun")];
const inheritEnv = ["HOME", "NODE_OPTIONS", "CI", "BUILD_SETUP_ENABLED", "CARGO_HOME", "RUSTUP_HOME", "CARGO_BUILD_JOBS", "GITHUB_PATH"];

// Each dependency builds before its consumer, including through scriptless packages.
function target(pkg: typeof packages[number], task: string): Task {
  const key = label(pkg.dir, task);
  if (tasks[key]) return tasks[key];
  if (active.has(key)) throw new Error("Workspace cycle at " + key);
  active.add(key);
  const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies })
    .filter(name => byName.has(name)).sort().map(name => target(byName.get(name), "build"));
  const before = task === "doc:documenter" ? [target(pkg, "doc:extractor")]
    : ["test", "doc", "doc:extractor"].includes(task) ? [target(pkg, "build")] : deps;
  const outputs = task === "build" ? outputDirs[pkg.dir] : undefined;
  const command = ["run", "--cwd", pkg.dir, task];
  const privateTest = task === "test" && existsSync(join(root, ".github/scripts/run-private-tests.sh"));
  const action = {
    bin: S.Host.bin(privateTest ? "bash" : "bun"),
    args: privateTest ? [".github/scripts/run-private-tests.sh", "bun", ...command] : command,
    tools, inheritEnv, sandbox: "none" as const,
    ...(task === "dev" ? { timeout: "24h" } : {}),
    data: [...before, ...common, files[label(pkg.dir, "files")] ??= S.Filegroup({
      cwd: pkg.dir,
      srcs: [S.glob("**/*", {
        exclude: ["dist", "build", "node_modules", ...(outputDirs[pkg.dir] ?? [])].map(name => name + "/**"),
      })],
    })],
  };
  tasks[key] = !pkg.scripts?.[task] ? group(before)
    : outputs ? S.Shell.Build({ ...action, outDirs: outputs.map(dir => "//" + pkg.dir + "/" + dir) })
    : reusable.has(task) ? S.Shell.Test(action)
    : S.Shell.Build({ ...action, cache: false });
  active.delete(key);
  return tasks[key];
}

// Only restore outputs whose paths and shared inputs the project declares.
const settings = existsSync(join(import.meta.dirname, "build.json")) ? read(".smithers/build.json") : {};
const outputDirs: Record<string, string[]> = settings.outputs ?? {};
// Lint and test run every time unless the project says their declared inputs decide whether they pass.
const reusable = new Set<string>(settings.reusable ?? []);
for (const name of reusable) {
  if (name !== "lint" && name !== "test") throw new Error("Only lint and test can be reusable, not " + name);
}
const common = [S.file("//.smithers/PACKAGE.ts"), S.file("//.smithers/WORKSPACE.ts"),S.file("//bun.lock"), S.file("//package.json"), S.file("//.smithers/bun.lock"),
  ...(existsSync(join(import.meta.dirname, "build.json")) ? [S.file("//.smithers/build.json")] : []),
  ...(settings.inputs?.length ? [files.files = S.Filegroup({ cwd: "//", srcs: settings.inputs.map((path: string) => S.glob(path)) })] : [])];
for (const name of ["build", "test", "lint", "dev", "doc", "doc:documenter"]) {
  const members = packages.map(pkg => target(pkg, name));
  tasks[name.replaceAll(":", "_")] = group(members);
}

export const Package = S.Package({ targets: { ...tasks, ...files } });
`

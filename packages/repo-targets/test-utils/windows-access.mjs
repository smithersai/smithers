/** Windows stat exposes the read-only attribute, not the principals that can read an entry. */
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { win32 } from "node:path"

const system = win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32")

// Use Windows PowerShell's .NET Framework directly. Get-Acl depends on the
// module path inherited from the invoking shell. Paths travel only as data.
const inspect = `
$ErrorActionPreference = 'Stop'
$sid = [System.Security.Principal.SecurityIdentifier]
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
[Console]::Out.WriteLine($user)
foreach ($path in $env:SMITHERS_TEST_PATHS.Split([char]10)) {
  if ([IO.Directory]::Exists($path)) { $acl = [IO.Directory]::GetAccessControl($path) }
  else { $acl = [IO.File]::GetAccessControl($path) }
  $grants = @()
  foreach ($rule in $acl.GetAccessRules($true, $true, $sid)) {
    if ($rule.AccessControlType -eq 'Allow') { $grants += $rule.IdentityReference.Value }
  }
  [Console]::Out.WriteLine(($grants -join ' '))
}`

/** Reject an empty response, a missing user grant or any unrelated principal. */
export function checkGrants(paths, output) {
  const [user, ...rules] = output.trimEnd().split(/\r?\n/)
  assert.match(user, /^S-1-\d+(?:-\d+)+$/)
  assert.equal(rules.length, paths.length)
  // Local System and built-in Administrators have privileged access like root.
  const trusted = new Set([user, "S-1-5-18", "S-1-5-32-544"])
  for (const [index, path] of paths.entries()) {
    const grants = rules[index].split(" ")
    assert.ok(grants.includes(user), `No grant to the current user for ${path}`)
    assert.deepEqual(grants.filter(sid => !trusted.has(sid)), [], `Unexpected access to ${path}`)
  }
}

export function assertPrivateWindowsPaths(paths) {
  assert.equal(process.platform, "win32")
  assert.ok(paths.length && paths.every(path => path && !/[\r\n]/.test(path)))
  const powershell = win32.join(system, "WindowsPowerShell", "v1.0", "powershell.exe")
  const output = execFileSync(powershell, ["-NoProfile", "-NonInteractive", "-Command", inspect], {
    encoding: "utf8", timeout: 10_000, windowsHide: true,
    env: { ...process.env, SMITHERS_TEST_PATHS: paths.join("\n") }
  })
  checkGrants(paths, output)
}

/** Restrict just a fresh fixture directory, never its children. Return the matching undo. */
export function denyDirectoryRight(path, right) {
  assert.equal(process.platform, "win32")
  assert.ok(right === "RD" || right === "WD")
  const who = execFileSync(win32.join(system, "whoami.exe"), ["/user"], { encoding: "utf8" })
  const sid = /S-1-[\d-]+/.exec(who)?.[0]
  assert.ok(sid, "whoami reported no user SID")
  const icacls = win32.join(system, "icacls.exe")
  execFileSync(icacls, [path, "/deny", `*${sid}:(${right})`])
  return () => { execFileSync(icacls, [path, "/remove:d", `*${sid}`]) }
}

/** Windows stat exposes the read-only attribute, not the principals that can read an entry. */
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { win32 } from "node:path"

const system = win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32")

// Use Windows PowerShell's .NET Framework directly. Get-Acl depends on the
// module path inherited from the invoking shell. Paths travel only as data.
const powershell = win32.join(system, "WindowsPowerShell", "v1.0", "powershell.exe")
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
  const output = execFileSync(powershell, ["-NoProfile", "-NonInteractive", "-Command", inspect], {
    encoding: "utf8", timeout: 10_000, windowsHide: true,
    env: { ...process.env, SMITHERS_TEST_PATHS: paths.join("\n") }
  })
  checkGrants(paths, output)
}

// Use the same token for the principal and the ACL update. A zero exit
// from icacls did not prove that the runner lost the requested right.
// Restrict the fixture entry alone. Never replace its other grants on undo.
const changeRight = `
$ErrorActionPreference = 'Stop'
$path = $env:SMITHERS_TEST_ENTRY
$type = if ($env:SMITHERS_TEST_KIND -eq 'file') { [IO.File] } else { [IO.Directory] }
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
$right = [System.Security.AccessControl.FileSystemRights]$env:SMITHERS_TEST_RIGHT
$deny = [System.Security.AccessControl.AccessControlType]::Deny
$rule = [System.Security.AccessControl.FileSystemAccessRule]::new($user, $right, $deny)
function Read-Denials($acl) {
  foreach ($entry in $acl.GetAccessRules($true, $false, [System.Security.Principal.SecurityIdentifier])) {
    if ($entry.IdentityReference -eq $user -and $entry.AccessControlType -eq $deny) { $entry }
  }
}
$acl = $type::GetAccessControl($path)
$apply = $env:SMITHERS_TEST_OPERATION -eq 'deny'
if ($apply) {
  if (Read-Denials $acl) { throw 'Fixture already has an explicit deny rule' }
  $acl.AddAccessRule($rule)
} else {
  $acl.RemoveAccessRuleSpecific($rule)
}
$type::SetAccessControl($path, $acl)
$actual = @(Read-Denials ($type::GetAccessControl($path)))
if ($apply) {
  if ($actual.Count -ne 1 -or $actual[0].FileSystemRights -ne $right -or $actual[0].InheritanceFlags -ne 0) {
    $acl.RemoveAccessRuleSpecific($rule)
    $type::SetAccessControl($path, $acl)
    throw "Did not deny $right on the fixture entry alone"
  }
} elseif ($actual.Count -ne 0) { throw "Failed to remove the denial of $right" }`

function denyEntryRight(path, kind, right) {
  assert.equal(process.platform, "win32")
  const change = operation => execFileSync(powershell, ["-NoProfile", "-NonInteractive", "-Command", changeRight], {
    timeout: 10_000, windowsHide: true,
    env: {
      ...process.env,
      SMITHERS_TEST_ENTRY: path,
      SMITHERS_TEST_KIND: kind,
      SMITHERS_TEST_RIGHT: right,
      SMITHERS_TEST_OPERATION: operation
    }
  })
  change("deny")
  return () => { change("restore") }
}

/** Restrict just a fresh fixture directory, never its children. Return the matching undo. */
export function denyDirectoryRight(path, right) {
  const rights = { RD: "ListDirectory", WD: "CreateFiles", AD: "CreateDirectories" }
  assert.ok(Object.hasOwn(rights, right))
  return denyEntryRight(path, "directory", rights[right])
}

/** Deny reading data from a fresh file while keeping the right to restore its ACL. */
export function denyFileRead(path) {
  return denyEntryRight(path, "file", "ReadData")
}

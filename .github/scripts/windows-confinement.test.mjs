import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

const workflow = readFileSync(new URL("../workflows/windows-confinement.yml", import.meta.url), "utf8")
const provision = workflow.split("      - name: Provision WSL2\n")[1]?.split("      - name:")[0]

test("downloads the pinned Microsoft package and verifies it before installation or launch", () => {
  assert.ok(provision)
  const release = provision.match(/\$url = 'https:\/\/github\.com\/microsoft\/WSL\/releases\/download\/(\d+\.\d+\.\d+)\/wsl\.(\d+\.\d+\.\d+)\.0\.x64\.msi'/)
  assert.ok(release, "use a versioned x64 release")
  assert.equal(release[1], release[2])
  assert.ok(provision.includes(`$expectedVersion = '${release[1]}.0'`))
  assert.match(provision, /\$sha256 = '[0-9a-f]{64}'/)
  const steps = [
    "curl.exe --fail --location --retry 3 --output $installer $url",
    "if ($LASTEXITCODE -ne 0) { throw 'WSL download failed' }",
    "Assert-WslInstaller $installer $sha256",
    "$reported = wsl --version",
    "if (-not (Test-WslVersion $reported $LASTEXITCODE $expectedVersion)) {",
    "Start-Process -FilePath msiexec.exe",
    "-Wait -PassThru",
    "if ($install.ExitCode -ne 0) { throw",
    "$reported = wsl --version",
    "if (-not (Test-WslVersion $reported $LASTEXITCODE $expectedVersion)) {",
    'throw "Expected WSL $expectedVersion after installation"',
    "wsl --set-default-version 2"
  ]
  let previous = -1
  for (const step of steps) {
    const index = provision.indexOf(step, previous + 1)
    assert.ok(index > previous, `missing or out-of-order provisioning step: ${step}`)
    previous = index
  }
})

test("only one successful WSL version report matching the pin permits reuse", () => {
  const verifier = provision?.match(/^          function Test-WslVersion[\s\S]*?^          \}/m)?.[0]
  assert.ok(verifier)
  const run = spawnSync(process.env.SMITHERS_PWSH ?? "pwsh", [
    "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", `${verifier}
    $v = '3.0.5.0'
    $good = "WSL version: $v"
    $wide = ($good.ToCharArray() -join [char]0)
    Test-WslVersion @($good, 'Kernel version: 6.6') 0 $v
    Test-WslVersion @($wide) 0 $v
    Test-WslVersion @($good) 1 $v
    Test-WslVersion @() 0 $v
    Test-WslVersion @('Kernel version: 3.0.5.0') 0 $v
    Test-WslVersion @('WSL version: 3.0.5.01') 0 $v
    Test-WslVersion @('WSL version: 3.0.4.0') 0 $v
    Test-WslVersion @($good, $good) 0 $v`
  ], { encoding: "utf8" })
  assert.ifError(run.error)
  assert.equal(run.status, 0, run.stderr)
  assert.deepEqual(run.stdout.trim().split(/\r?\n/), ["True", "True", "False", "False", "False", "False", "False", "False"])
})

test("the actual PowerShell guard accepts a matching digest and refuses changed bytes", () => {
  const guard = provision?.match(/^          function Assert-WslInstaller[\s\S]*?^          \}/m)?.[0]
  assert.ok(guard)
  const directory = mkdtempSync(join(tmpdir(), "wsl release "))
  const path = join(directory, "package.msi")
  const check = () => spawnSync(process.env.SMITHERS_PWSH ?? "pwsh", [
    "-NoLogo", "-NoProfile", "-NonInteractive", "-Command",
    `${guard}\nAssert-WslInstaller $env:SMITHERS_TEST_PATH $env:SMITHERS_TEST_DIGEST`
  ], {
    encoding: "utf8",
    env: { ...process.env, SMITHERS_TEST_PATH: path, SMITHERS_TEST_DIGEST: createHash("sha256").update("original").digest("hex") }
  })
  try {
    writeFileSync(path, "original")
    const valid = check()
    assert.ifError(valid.error)
    assert.equal(valid.status, 0, valid.stderr)
    writeFileSync(path, "changed")
    const changed = check()
    assert.ifError(changed.error)
    assert.notEqual(changed.status, 0)
    assert.match(changed.stderr, /WSL installer digest mismatch/)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

// Conversion is not an idempotent assertion: WSL returns
// WSL_E_VM_MODE_INVALID_STATE when the distro is already at version 2 (#4166).
test("provisioning launches the installed WSL2 distro without converting it again", () => {
  assert.ok(provision, "missing WSL2 provisioning step")
  assert.doesNotMatch(provision, /wsl\s+--set-version\b/)
  assert.match(provision, /wsl --set-default-version 2/)
  assert.match(provision, /wsl --install --distribution Ubuntu-24\.04 --no-launch --web-download/)
  assert.match(provision, /\$kernel = wsl --distribution Ubuntu-24\.04 --user root --exec uname -r\n\s+if \(\$LASTEXITCODE -ne 0\) \{ throw 'WSL2 launch failed' \}/)
  assert.match(provision, /Assert-Wsl2Kernel \(\(\$kernel -join "`n"\)\.Trim\(\)\)/)
  assert.match(workflow, /node --test \.github\/scripts\/windows-confinement\.test\.mjs/)
})

// Execute the workflow's real pure PowerShell verifier, with kernel releases
// as data. No WSL executable, child process or host service is replaced.
const checkKernel = (kernel) => {
  const verifier = provision?.match(/^          function Assert-Wsl2Kernel[\s\S]*?^          \}/m)?.[0]
  assert.ok(verifier, "missing runtime WSL2 kernel verification")
  const result = spawnSync(process.env.SMITHERS_PWSH ?? "pwsh", [
    "-NoLogo", "-NoProfile", "-NonInteractive", "-Command",
    `${verifier}\nAssert-Wsl2Kernel $env:SMITHERS_TEST_KERNEL`
  ], { encoding: "utf8", env: { ...process.env, SMITHERS_TEST_KERNEL: kernel } })
  assert.ifError(result.error)
  return result
}

for (const kernel of [
  "5.15.167.4-microsoft-standard-WSL2",
  "6.6.87.2-microsoft-standard-WSL2",
  "6.6.87.2-microsoft-standard-WSL2\r\n"
]) {
  test(`accepts a running WSL2 kernel: ${JSON.stringify(kernel)}`, () => {
    const result = checkKernel(kernel)
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /WSL2 kernel:/)
    assert.ok(result.stdout.includes(kernel.trim()))
  })
}

for (const kernel of [
  "",
  "4.4.0-19041-Microsoft",
  "6.8.0-1040-azure",
  "6.6.87.2-microsoft-standard-WSL2\n6.8.0-1040-azure",
  "6.6.87.2-microsoft-standard-WSL2-extra"
]) {
  test(`refuses missing, WSL1 or non-WSL2 kernel evidence: ${JSON.stringify(kernel)}`, () => {
    const result = checkKernel(kernel)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /Expected a running WSL2 kernel/)
    assert.doesNotMatch(result.stdout, /WSL2 kernel:/)
  })
}

// The pinned upstream jj release is packed with ./jj, not jj. GNU tar treats
// those member names differently; reproduce that with a real archive (#4166).
test("extracts the jj executable using the pinned release archive layout", () => {
  const member = workflow.match(/tar -xzf \/tmp\/jj\.tar\.gz -C \/usr\/local\/bin ([^\r\n]+)/)?.[1]
  assert.ok(member, "missing jj archive extraction")
  const root = mkdtempSync(join(tmpdir(), "smithers-wsl-jj-"))
  try {
    const source = join(root, "source")
    mkdirSync(source)
    writeFileSync(join(source, "jj"), "pinned release executable contents\n")
    const archive = join(root, "jj.tar.gz")
    const packed = spawnSync("tar", ["-czf", archive, "-C", source, "./jj"], { encoding: "utf8" })
    assert.ifError(packed.error)
    assert.equal(packed.status, 0, packed.stderr)
    const extracted = spawnSync("tar", ["-xOzf", archive, member], { encoding: "utf8" })
    assert.ifError(extracted.error)
    assert.equal(extracted.status, 0, extracted.stderr)
    assert.equal(extracted.stdout, "pinned release executable contents\n")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// A fresh Ubuntu WSL image does not supply libatomic.so.1, which the pinned
// Node 26 binary links. Keep that dependency before the first Node execution.
test("provisions and verifies the pinned Linux toolchain runtime dependencies", () => {
  const setup = workflow.split("      - name: Install the WSL2 toolchain and checkout\n")[1]?.split("      - name:")[0]
  assert.ok(setup, "missing WSL2 toolchain provisioning")
  const apt = setup.match(/apt-get install -y ([^\r\n]+)/)
  assert.ok(apt, "missing Linux toolchain packages")
  assert.ok(apt[1].split(/\s+/).includes("libatomic1"), "Node 26 requires libatomic.so.1 in a fresh WSL distro")
  assert.ok(setup.indexOf(apt[0]) < setup.indexOf('node -p'), "install runtime libraries before executing Node")
  assert.match(setup, /tar -xJf [^\n]+\n\s+node --version/)
  assert.match(setup, /tar -xzf \/tmp\/jj\.tar\.gz -C \/usr\/local\/bin \.\/jj\n\s+jj --version/)
  assert.match(setup, /bwrap --version/)
})

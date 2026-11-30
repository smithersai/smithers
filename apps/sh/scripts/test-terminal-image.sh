#!/bin/sh
# Exercise the image's actual entrypoint. Each exec starts a fresh client.
set -eu
image=${1:?usage: test-terminal-image.sh IMAGE amd64|arm64}
arch=${2:?expected image architecture required}
case "$arch" in
  amd64) machine=62 ;;
  arm64) machine=183 ;;
  *) echo 'Expected amd64 or arm64.' >&2; exit 2 ;;
esac
runtime=${CONTAINER_ENGINE:-docker}
container=$("$runtime" run --platform "linux/$arch" --detach --env SH_TEST_PRIVATE_SENTINEL=must-not-reach-shell --network none --cap-drop ALL --security-opt no-new-privileges "$image")
trap '"$runtime" rm --force "$container" >/dev/null' EXIT

client() {
  "$runtime" exec "$container" zmux --no-spawn "$@"
}

attempt=0
until client ls >/dev/null 2>&1; do
  if [ "$("$runtime" inspect --format '{{.State.Running}}' "$container")" != true ] || [ "$attempt" -ge 50 ]; then
    "$runtime" logs "$container" >&2
    echo 'The image did not start a reachable terminal daemon.' >&2
    exit 1
  fi
  attempt=$((attempt + 1))
  sleep 0.1
done

image_id=$("$runtime" inspect --format '{{.Image}}' "$container")
test "$("$runtime" image inspect --format '{{.Architecture}}' "$image_id")" = "$arch"
"$runtime" exec "$container" sh -eu -c '
  for program in zmux zmuxd zmux-connect; do
    test "$("$program" --version)" = "$program 0.5.0" || {
      echo "Unexpected $program release" >&2
      exit 1
    }
  done
  for program in zmux zmuxd zmux-connect sfs node jj bun; do
    path=$(command -v "$program")
    actual=$(od -An -tu2 -j18 -N2 "$path" | tr -d "[:space:]")
    if [ "$actual" != "$1" ]; then
      echo "$program has ELF machine $actual, expected $1" >&2
      exit 1
    fi
  done
  test -x /usr/bin/fusermount3
  test -u /usr/bin/fusermount3
  test "$(stat -c %u /usr/bin/fusermount3)" = 0
' check "$machine"

# The image must run as its declared unprivileged user, including provider exec.
test "$("$runtime" exec "$container" id -u)" = 1000
client new startup-check --command '/bin/bash --noprofile --norc' --cwd /workspace >/dev/null
client send startup-check 'test -z "${SH_TEST_PRIVATE_SENTINEL+x}" && test "$(id -u)" = 1000 && test "$PWD" = /workspace && printf "CLEAN""_SCOPE\n"' --enter >/dev/null
client wait startup-check --pattern CLEAN_SCOPE --timeout-ms 5000 >/dev/null
client send startup-check 'cd /tmp && export CHECK_VALUE=persistent' --enter >/dev/null
client send startup-check 'test -t 0 && printf "PTY=%s:%s\n" "$CHECK_VALUE" "$PWD"' --enter >/dev/null
client wait startup-check --pattern 'PTY=persistent:/tmp' --timeout-ms 5000 >/dev/null
client screen startup-check --format plain | grep -F 'PTY=persistent:/tmp' >/dev/null
printf '%s\n' 'Image daemon and PTY state verified across client connections.'

# Exercise the actual shipped SDK entrypoint using pipe IO, never an outer PTY.
# Only a synthetic marker is printed; raw terminal content stays in this test.
client new b01e0000-0000-4000-8000-000000000001 --command '/bin/bash --noprofile --norc' --cwd /workspace >/dev/null
"$runtime" exec --user 1000:1000 -i "$container" node --input-type=module <<'NODE'
import assert from "node:assert/strict"
import { readFileSync, accessSync, constants } from "node:fs"
import { spawn } from "node:child_process"
const helper = "/usr/local/bin/smithers-terminal-attach"
assert.equal(process.getuid(), 1000)
accessSync(helper, constants.X_OK)
assert.equal(readFileSync(helper, "utf8").split("\n")[0], "#!/usr/bin/env node")
const sdk = await import("/usr/local/lib/zmux-sdk/src/index.ts")
assert.equal(typeof sdk.ZmuxClient.connect, "function")
assert.equal(typeof sdk.PaneStreamReconciler, "function")
const child = spawn(helper, ["b01e0000-0000-4000-8000-000000000001", "80", "24"], { stdio: ["pipe", "pipe", "pipe"] })
let buffer = ""
let output = ""
let stderr = ""
let ready = false
let marker = false
let ended = false
const timer = setTimeout(() => { child.kill(); throw new Error("Private terminal helper timed out") }, 10000)
child.stderr.on("data", chunk => { stderr += chunk.toString() })
child.stdout.on("data", chunk => {
  buffer += chunk.toString()
  assert.ok(buffer.length < 256 * 1024)
  let at
  while ((at = buffer.indexOf("\n")) >= 0) {
    const frame = JSON.parse(buffer.slice(0, at))
    buffer = buffer.slice(at + 1)
    assert.notEqual(frame.type, "error", "Private helper refused its shipped contract")
    if (frame.type === "ready") {
      assert.equal(ready, false)
      assert.equal(frame.exited, false)
      ready = true
      child.stdin.write(JSON.stringify({ type: "mode", write: true }) + "\n")
      const command = "test \"$PWD\" = /workspace && test \"$(id -u)\" = 1000 && test -z \"${SH_TEST_PRIVATE_SENTINEL+x}\" && printf 'PRIVATE_PIPE''_OK\\n'; exit\n"
      child.stdin.write(JSON.stringify({ type: "input", data: Buffer.from(command).toString("base64") }) + "\n")
    } else if (frame.type === "output") {
      assert.ok(ready, "Output preceded ready")
      const bytes = Buffer.from(frame.data, "base64")
      assert.ok(bytes.length <= 64 * 1024)
      output += bytes.toString()
      if (output.includes("PRIVATE_PIPE_OK")) marker = true
    } else if (frame.type === "ended") {
      assert.ok(ready)
      ended = true
    }
  }
})
const exit = await new Promise((resolve, reject) => { child.on("error", reject); child.on("close", code => resolve(code)) })
clearTimeout(timer)
assert.equal(exit, 0)
assert.equal(stderr, "")
assert.ok(ready && marker && ended)
console.log("Shipped private SDK helper, scope, marker and bounded exit verified.")
NODE

"$runtime" exec -i "$container" node --input-type=module < "$(dirname "$0")/test-hub-hook-native.mjs"

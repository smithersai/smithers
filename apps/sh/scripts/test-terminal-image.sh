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
container=$("$runtime" run --platform "linux/$arch" --detach --network none --cap-drop ALL --security-opt no-new-privileges "$image")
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
' check "$machine"

client new startup-check --command /bin/sh --cwd /workspace >/dev/null
client send startup-check 'cd /tmp && export CHECK_VALUE=persistent' --enter >/dev/null
client send startup-check 'test -t 0 && printf "PTY=%s:%s\n" "$CHECK_VALUE" "$PWD"' --enter >/dev/null
client wait startup-check --pattern 'PTY=persistent:/tmp' --timeout-ms 5000 >/dev/null
client screen startup-check --format plain | grep -F 'PTY=persistent:/tmp' >/dev/null
printf '%s\n' 'Image daemon and PTY state verified across client connections.'

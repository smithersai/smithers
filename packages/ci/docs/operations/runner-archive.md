# Stage a Linux runner for generated jobs

A runner image can carry the tools a generated job uses without installing
the agent SDK and interactive UI on every run. The opt-in archive supports
`smithers-ci apply --check` and `smthrs ci` with the generated workspace,
the standard Node bundles and the native Linux recorder. Use the full install
for custom declarations, other subcommands, optional integrations and hosts
that disable the bundles.

The generated workflow continues to use npm by default. This procedure is
for operators who build their own trusted runner images or provision a
separate tool directory for each job.

## Prepare the image

Use Linux x64, GNU tar, gzip, Git, npm and Node 26. Use a clean packaging
host outside any checkout that will run jobs. Give the packer only a trusted
npm prefix. It reads the installed files and preserves the installed versions.
It does not authenticate the source packages.

From the Smithers repository root, set `VERSION` to the exact published
version pinned by the generated job. Install the tools and run the smoke
test with the same kernel permissions as the job. Use an unprivileged user.

```sh
set -eu
: "${VERSION:?Set the exact version from the generated workflow}"
prefix="$(mktemp -d)"
npm install --prefix "$prefix" --ignore-scripts --no-audit --no-fund \
  "@smthrs/cli@$VERSION" "smithers-ci@$VERSION"
node packages/ci/test/package/runner.e2e.mjs "$prefix"
node packages/ci/scripts/stage-ci-runner.mjs "$prefix" runner.tar.gz
```

The test extracts the runner outside the checkout. It checks that both
installs agree about stale files, that the full install reuses a native
result from the archive and that changing a required input fails both runs.
The restored input must pass again. The packer prints the versions, file
count, compressed size and SHA-256 digest. It refuses to overwrite an
existing archive. Delete the temporary install after validation.

## Provision a job

Keep the archive and its expected SHA-256 in trusted release storage. Pin the
digest in the image configuration independently of the archive. Give each
job a fresh directory. Never reuse an executable directory written by an
earlier job.

Use this step in an external job that runs the same commands as the
generated workflow. Leave the workflow file untouched. Replace only the CLI
installation step. Keep the runner's Node setup before this step and the
existing generated file check, project tool setup, sandbox, cache and CI
steps after it.

```sh
set -eu
: "${RUNNER_TEMP:?}" "${RUNNER_SHA256:?}"
case "$RUNNER_SHA256" in *[!0-9a-f]*) exit 1 ;; esac
test "${#RUNNER_SHA256}" -eq 64
directory="$RUNNER_TEMP/smithers-cli"
mkdir "$directory"
cd /opt/smithers
printf '%s  runner.tar.gz\n' "$RUNNER_SHA256" | sha256sum --check -
tar -xzf runner.tar.gz -C "$directory"
ln -s "$(node -p process.execPath)" "$directory/node"
```

Validate the actual workload on both installations, including a cold run, a repeat,
a failing change and restored artifacts. Reject the image if any required
module, native recorder, target or output differs. Rebuild the archive and
repeat validation whenever the pin changes. To roll back, restore the
original install step with its exact package versions.

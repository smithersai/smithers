# Stage a Linux runner for generated jobs

A runner image can carry the tools a generated job uses without installing
the agent SDK and interactive UI on every run. The opt-in archive supports
`smithers-ci apply --check` and `smthrs ci` with the generated workspace,
the standard Node bundles and the native Linux recorder. Use the full install
for custom declarations, other subcommands, optional integrations and hosts
that disable the bundles.

The workflow uses npm by default. A managed image can supply an archive on
Linux x64 when the job installs both packages together. Separate planning
and publishing jobs keep their usual installation steps.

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

## Configure the runner

Use a trusted, read-only location for the archive. Configure both environment
variables in the runner image before starting the runner service.

- Set `SMITHERS_CI_RUNNER_ARCHIVE` to the absolute path of the archive,
  such as `/opt/smithers/runner.tar.gz`.
- Set `SMITHERS_CI_RUNNER_SHA256` to the lowercase SHA-256 digest from the
  trusted packaging step.

Pin the digest independently of the archive. Never obtain either variable
from the checkout or a cache that jobs can write. Use a separate image per
release and keep the runner's temporary directory private to each job.
The image needs GNU tar at `/usr/bin/tar` and gzip on the system path.

Run `smithers-ci apply` with the matching release to regenerate the workflow.
Look for `SMITHERS_CI_RUNNER_ARCHIVE` in the generated setup step. Older
workflows without this check still install from npm. The new step verifies
the digest before unpacking those same bytes, then checks all three package
versions before running the tools. Incomplete settings, corrupt archives and
version mismatches stop the job. The generated file check and project Node
setup run as usual.

Validate the actual workload on both installations, including a cold run,
a repeat, a failing change and restored artifacts. Reject the image if any
required module, native recorder, target or output differs. Repeat validation
whenever the pin changes. To return to npm, unset both variables in the
runner configuration and start a fresh job.

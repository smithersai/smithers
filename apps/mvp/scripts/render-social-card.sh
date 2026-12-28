#!/bin/sh
# Keep the hosted apps, product pages and documentation on the same templates.
set -eu
cd "$(dirname "$0")/../../.."
node packages/smithers/ui/design/sync-identity.mjs
exec node apps/site/scripts/render-og.mjs

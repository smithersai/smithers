#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
site=packages/fs/site

node "$site/build.mjs"
node --test --experimental-test-coverage \
  --test-coverage-include="$site/agent.mjs" --test-coverage-include="$site/oauth.mjs" --test-coverage-include="$site/storage.mjs" \
  --test-coverage-lines=100 --test-coverage-functions=100 --test-coverage-branches=100 \
  "$site"/*.test.mjs
python3 -I "$site/compare.test.py"
node --test --test-concurrency=1 "$site"/*.browser.mjs
GROVE_LIVE=0 node_modules/.bin/playwright test --config "$site/playwright.config.mjs"

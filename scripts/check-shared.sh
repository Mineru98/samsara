#!/bin/sh
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
node "$root/scripts/build-shared-modules.mjs" --check --root "$root"
exec node "$root/scripts/build-skill-agents.mjs" --check --root "$root"

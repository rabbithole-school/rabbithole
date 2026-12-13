#!/usr/bin/env bash
# Convenience wrapper: requires ANTHROPIC_API_KEY, then runs the harness.
set -euo pipefail
: "${ANTHROPIC_API_KEY:?ANTHROPIC_API_KEY must be set}"
cd "$(dirname "$0")/../.."
# The tutor's import chain reaches @convex-dev/auth/server, which only exports an
# ESM `import` entry; without this condition tsx dies with ERR_PACKAGE_PATH_NOT_EXPORTED.
export NODE_OPTIONS="${NODE_OPTIONS:-} --conditions=import"
exec npx tsx evals/problems-in-chat/run.ts "$@"

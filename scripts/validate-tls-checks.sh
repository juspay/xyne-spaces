#!/bin/bash

# TLS guard: a TLS client checks the server's certificate. Without that, whoever answers the
# connection gets the password and the data. For a private CA, pass the CA instead (redisTls in
# packages/redis-iam). Checks every tracked file as it is now.

set -euo pipefail

PATTERN='rejectUnauthorized["'"'"']?: *(false|!1)|NODE_TLS_REJECT_UNAUTHORIZED|ssl_cert_reqs["'"'"']?\]? *[=:] *["'"'"']?none|CERT_NONE|InsecureSkipVerify: *true|danger_accept_invalid_(certs|hostnames)\(true'

# Known uses, by file. Don't add one: fix the connection.
ALLOWED='^(apps/backend/src/zero/server\.ts|helm-charts/CHARTS\.md|packages/redis-iam/test/redis-iam\.test\.mjs|scripts/validate-tls-checks\.sh):'

found=$(git grep -nEi "$PATTERN" -- ':!*.lock' ':!pnpm-lock.yaml' | grep -vE "$ALLOWED" || true)
if [ -n "$found" ]; then
    echo "❌ TLS guard: these connections don't check the server's certificate:" >&2
    echo "$found" | cut -c1-200 >&2
    exit 1
fi
echo "✅ TLS guard passed"

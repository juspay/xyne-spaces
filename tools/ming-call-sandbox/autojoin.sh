#!/bin/bash
# Watches the local Xyne database and sends the Ming bot into every new active call, once per call.
# Usage: ./autojoin.sh   (DATABASE_URL from .env, else from apps/backend/.env.local)
set -uo pipefail
cd "$(dirname "$0")"
[ -f .env ] && set -a && . ./.env && set +a
DB="${DATABASE_URL:-$(grep -E '^DATABASE_URL=' ../../apps/backend/.env.local 2>/dev/null | cut -d= -f2- | tr -d '"')}"
DB="${DB%%\?*}"   # psql rejects Prisma's ?schema=public
[ -n "$DB" ] || { echo "Set DATABASE_URL in .env" >&2; exit 1; }
CONTROL="${CONTROL:-http://localhost:7700}"

last=""
echo "[autojoin] watching for active calls"
while true; do
  id=$(psql "$DB" -Atc "select \"externalId\" from calls where status='ACTIVE' order by \"createdAt\" desc limit 1" 2>/dev/null)
  if [ -n "$id" ] && [ "$id" != "$last" ]; then
    sleep 3   # let the caller's room come up first
    echo "[autojoin] $(date +%T) joining $id: $(curl -s -m 120 -X POST "$CONTROL/join?url=/call/$id")"
    last="$id"
  fi
  sleep 2
done

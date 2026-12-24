#!/usr/bin/env bash
set -euo pipefail

# WebSocket workspace gate guard
# ------------------------------
# Every packet the backend sends to a client must go through
# apps/backend/src/services/websocketWorkspaceGate.ts. Each of its send methods names the workspace
# the data belongs to and delivers only to sockets authenticated in that workspace. An emit anywhere
# else (`io.emit`, `io.to(room).emit`, `socket.emit`, `socket.to(room).emit`, `socket.broadcast...`)
# reaches whoever is in the room or on the server, which is how presence ended up global (F-061).
#
# This guard fails when:
#   - socket.io is imported outside websocketService.ts and the gate (no other file gets a server);
#   - an `.emit(` is called on an `io` or `socket` value (directly or through
#     .to/.in/.except/.local/.broadcast/.volatile/.timeout/.compress) outside the gate.
# Comment lines are ignored. It is a grep, so it catches the usual spellings, not every alias: a
# reviewer still owns the rest. There is no inline escape hatch; changing the allowed files means
# changing this script, which is owned in .github/CODEOWNERS.
#
# It runs as the backend `prebuild` hook (pre-commit build, CI, image build) and from pre-commit.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# Not git rev-parse: in a worktree hook GIT_DIR is set (see validate-unreadable-boundaries.sh).
REPO_ROOT="${SCRIPT_DIR%/*}"
SRC="$REPO_ROOT/apps/backend/src"
GATE="services/websocketWorkspaceGate.ts"
SERVICE="services/websocketService.ts"

failed=0

files=$(cd "$SRC" && find . -type f \( -name '*.ts' -o -name '*.tsx' \) \
  -not -path '*/node_modules/*' -not -path '*/__tests__/*' \
  -not -name '*.test.ts' -not -name '*.spec.ts' | sed 's|^\./||' | sort)

code_lines() {
  # Line-numbered, with whole-line comments dropped.
  grep -nE "$1" "$SRC/$2" | grep -vE '^[0-9]+:[[:space:]]*(//|/?\*)' || true
}

IMPORT_RE="from ['\"]socket\.io['\"]|require\(['\"]socket\.io['\"]\)"
EMIT_RE='\b(io|socket)\??((\.(to|in|except|local|broadcast|volatile|timeout|compress))(\([^)]*\))?)*\??\.emit(WithAck)?\('

while IFS= read -r file; do
  [ -n "$file" ] || continue

  if [ "$file" != "$GATE" ] && [ "$file" != "$SERVICE" ]; then
    hits=$(code_lines "$IMPORT_RE" "$file")
    if [ -n "$hits" ]; then
      echo "❌ apps/backend/src/$file imports socket.io:"
      echo "$hits" | sed 's/^/     /'
      failed=1
    fi
  fi

  if [ "$file" != "$GATE" ]; then
    hits=$(code_lines "$EMIT_RE" "$file")
    if [ -n "$hits" ]; then
      echo "❌ apps/backend/src/$file sends to a socket outside the workspace gate:"
      echo "$hits" | sed 's/^/     /'
      failed=1
    fi
  fi
done <<< "$files"

if [ "$failed" -ne 0 ]; then
  echo ""
  echo "   Send through the gate in websocketService (this.gate.sendToSocket / sendToSocketId /"
  echo "   sendToRoom), naming the workspace the data belongs to. It delivers only to sockets"
  echo "   authenticated in that workspace. Data with no tenant in it: sendError, or sendToEveryone"
  echo "   with the event added to DEPLOYMENT_WIDE_EVENTS in $GATE."
  exit 1
fi

echo "✅ WebSocket workspace gate: every socket send in apps/backend goes through $GATE."

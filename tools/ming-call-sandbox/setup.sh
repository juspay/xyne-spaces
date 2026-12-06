#!/bin/bash
# One-time setup for the Ming call sandbox. Safe to re-run: each step skips or redoes cleanly.
#   1. checks Docker, psql and the local dev stack
#   2. writes .env (asks for the Ming server)
#   3. checks that new calls are created unencrypted (Ming has no call key yet)
#   4. recreates the dev LiveKit container with a config whose media ports work locally
#   5. builds the sandbox image
#
# Ming joins calls as a LiveKit agent participant, so there is no bot account to create.
#
# Usage: ./setup.sh
# Non-interactive: MING_HOST=host:port [BACKEND_DIR=path/to/apps/backend] ./setup.sh
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
BACKEND_DIR="${BACKEND_DIR:-$repo/apps/backend}"   # where the backend you run lives (its .env.local and node_modules)
cd "$here"

step() { printf '\n\033[1m%s\033[0m\n' "$*"; }
ok()   { printf '  \033[32m✓\033[0m %s\n' "$*"; }
warn() { printf '  \033[33m!\033[0m %s\n' "$*"; }
fail() { printf '  \033[31m✗\033[0m %s\n' "$*" >&2; exit 1; }
http_ok() { [ "$(curl -s -m 4 -o /dev/null -w '%{http_code}' "$1")" != "000" ]; }
env_get() { grep -E "^$1=" .env 2>/dev/null | tail -1 | cut -d= -f2-; }
env_set() {   # replace or append KEY=value in .env
  if grep -qE "^$1=" .env; then sed -i.bak "s#^$1=.*#$1=$2#" .env && rm -f .env.bak; else echo "$1=$2" >> .env; fi
}

step "1. Prerequisites"
command -v docker >/dev/null && docker info >/dev/null 2>&1 || fail "Docker isn't running."
ok "Docker"
command -v psql >/dev/null && ok "psql (used by autojoin.sh)" || warn "psql not found: autojoin.sh needs it (brew install libpq)"
http_ok http://localhost:3001/api/v2/auth/providers && ok "backend on :3001" || fail "No backend on :3001. Start the dev stack first (see the repo README)."
http_ok http://localhost:5173/ && ok "dashboard on :5173" || fail "No dashboard on :5173. Start it first (pnpm dev in apps/dashboard)."
[ -f "$BACKEND_DIR/.env.local" ] || fail "No $BACKEND_DIR/.env.local. Set BACKEND_DIR to the apps/backend you run."
ok "backend config at $BACKEND_DIR"

step "2. Settings (.env)"
if [ -f .env ]; then ok ".env exists, keeping it"; else cp .env.example .env; ok "created .env from .env.example"; fi
ming="${MING_HOST:-$(env_get MING_HOST)}"
if [ -z "$ming" ] && [ -t 0 ]; then read -r -p "  Ming server (host:port, reachable over the VPN): " ming; fi
if [ -n "$ming" ]; then env_set MING_HOST "$ming"; ok "MING_HOST=$ming"; else warn "MING_HOST is empty: the bot will join calls but can't talk. Set it in .env."; fi
if [ -n "$ming" ]; then
  http_ok "http://$ming/health" && ok "Ming server reachable" || warn "Can't reach http://$ming right now (VPN off?)"
fi
if [ -z "$(env_get DATABASE_URL)" ]; then
  db="$(grep -E '^DATABASE_URL=' "$BACKEND_DIR/.env.local" | cut -d= -f2- | tr -d '"')"
  [ -n "$db" ] && env_set DATABASE_URL "${db%%\?*}" && ok "DATABASE_URL taken from the backend config"
fi

step "3. Call encryption"
# Calls are end-to-end encrypted and Ming doesn't fetch the call key yet, so it could neither hear
# nor be heard. The backend's dev-only switch creates new calls unencrypted.
if grep -qE '^LOCAL_DISABLE_CALL_E2EE="?true"?' "$BACKEND_DIR/.env.local"; then
  ok "LOCAL_DISABLE_CALL_E2EE=true in the backend config"
else
  warn "add LOCAL_DISABLE_CALL_E2EE=true to $BACKEND_DIR/.env.local and restart the backend;"
  warn "until then Ming joins calls but hears only noise and nobody hears or sees it"
fi

step "4. LiveKit"
./livekit/up.sh 2>&1 | sed 's/^/  /' | tail -2
for _ in $(seq 1 20); do http_ok http://localhost:7880/ && break; sleep 1; done
http_ok http://localhost:7880/ && ok "LiveKit on :7880 with local media ports" || warn "LiveKit didn't answer on :7880 yet; check: docker logs \${COMPOSE_PROJECT_NAME:-xyne-spaces}-livekit"

step "5. Sandbox image (a few minutes the first time)"
docker build -q -t ming-call-sandbox . >/dev/null && ok "built ming-call-sandbox"

step "Done. Next:"
cat <<'EOF'
  ./run.sh          start the bot (waits for a call)
  ./autojoin.sh     keep running: sends the bot into every new call
  Watch its screen: http://localhost:6080/vnc.html?autoconnect=1&resize=scale

  Calls must be unencrypted for now (step 3, and "Known problems" in README.md).
EOF

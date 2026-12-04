#!/bin/bash
# One-time setup for the Ming call sandbox. Safe to re-run: each step skips or redoes cleanly.
#   1. checks Docker, psql and the local dev stack
#   2. writes .env (asks for the Ming server; generates a bot password if none is given)
#   3. creates the bot's Xyne login (re-running resets it to the password in .env)
#   4. recreates the dev LiveKit container with a config whose media ports work locally
#   5. builds the sandbox image
#
# Usage: ./setup.sh
# Non-interactive: MING_HOST=host:port [BOT_PASSWORD=…] [BACKEND_DIR=path/to/apps/backend] ./setup.sh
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
password="${BOT_PASSWORD:-$(env_get BOT_PASSWORD)}"
if [ -z "$password" ]; then password="ming-$(openssl rand -hex 8)"; ok "generated a bot password"; fi
env_set BOT_PASSWORD "$password"
email="$(env_get BOT_EMAIL)"; email="${email:-ming-bot@xyne.ai}"; env_set BOT_EMAIL "$email"
if [ -z "$(env_get DATABASE_URL)" ]; then
  db="$(grep -E '^DATABASE_URL=' "$BACKEND_DIR/.env.local" | cut -d= -f2- | tr -d '"')"
  [ -n "$db" ] && env_set DATABASE_URL "${db%%\?*}" && ok "DATABASE_URL taken from the backend config"
fi

step "3. Bot login ($email)"
if out="$(cd "$BACKEND_DIR" && pnpm exec dotenv -e .env.local -- pnpm exec tsx scripts/create-dev-login.ts "$email" "$password" 2>&1)"; then
  echo "$out" | grep -E "✅" | sed 's/^ */  /'
  ok "the bot signs in with the password in .env"
else
  echo "$out" | tail -5 | sed 's/^/  /'
  fail "couldn't create the bot login (does $BACKEND_DIR have node_modules and a generated Prisma client?)"
fi

step "4. LiveKit"
./livekit/up.sh 2>&1 | sed 's/^/  /' | tail -2
for _ in $(seq 1 20); do http_ok http://localhost:7880/ && break; sleep 1; done
http_ok http://localhost:7880/ && ok "LiveKit on :7880 with local media ports" || warn "LiveKit didn't answer on :7880 yet; check: docker logs \${COMPOSE_PROJECT_NAME:-xyne-spaces}-livekit"

step "5. Sandbox image (a few minutes the first time)"
docker build -q -t ming-call-sandbox . >/dev/null && ok "built ming-call-sandbox"

step "Done. Next:"
cat <<'EOF'
  ./run.sh          start the bot (signs in, then waits for a call)
  ./autojoin.sh     keep running: sends the bot into every new call
  Watch its screen: http://localhost:6080/vnc.html?autoconnect=1&resize=scale

  Calls must be unencrypted for the bot's mic to work (see "Known problems" in README.md).
EOF

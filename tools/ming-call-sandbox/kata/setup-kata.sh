#!/bin/bash
# One-time setup for running the Ming sandbox in a Kata microVM on a Mac, like claw's sandboxes in
# the cluster: Lima VM (nested virtualization) -> k3s -> Kata Containers. Safe to re-run.
# Needs an Apple M3 or newer on macOS 15+, Homebrew and Docker (OrbStack or Docker Desktop).
# Usage: tools/ming-call-sandbox/kata/setup-kata.sh   (then kata/up.sh to start the bot)
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
VM="${LIMA_VM:-ming-kata}"
ok()   { printf '  \033[32m✓\033[0m %s\n' "$*"; }
fail() { printf '  \033[31m✗\033[0m %s\n' "$*" >&2; exit 1; }

echo "1. This Mac"
[ "$(uname -s)/$(uname -m)" = "Darwin/arm64" ] || fail "needs a Mac with Apple silicon"
chip="$(sysctl -n machdep.cpu.brand_string)"
echo "$chip" | grep -qE "Apple M([3-9]|[1-9][0-9])" || fail "needs an M3 or newer for nested virtualization (this is: $chip)"
[ "$(sw_vers -productVersion | cut -d. -f1)" -ge 15 ] || fail "needs macOS 15 or newer"
ok "$chip, macOS $(sw_vers -productVersion)"
command -v brew >/dev/null || fail "needs Homebrew (https://brew.sh)"
command -v docker >/dev/null && docker info >/dev/null 2>&1 || fail "needs Docker running (to build the bot's image)"
ok "Homebrew and Docker"

echo "2. Lima VM ($VM)"
command -v limactl >/dev/null || { brew install lima >/dev/null; }
ok "Lima $(limactl --version | awk '{print $3}')"
case "$(limactl list --format '{{.Status}}' "$VM" 2>/dev/null || true)" in
  Running) ok "VM already running" ;;
  Stopped) limactl start --tty=false "$VM" >/dev/null 2>&1; ok "VM started" ;;
  *)       echo "  creating the VM (Ubuntu, 6 CPUs, 12 GB, nested virtualization; a few minutes)…"
           limactl start --name="$VM" --tty=false "$here/lima.yaml" >/dev/null 2>&1; ok "VM created" ;;
esac
limactl shell "$VM" -- test -c /dev/kvm || fail "the VM has no /dev/kvm: nested virtualization isn't available"
ok "/dev/kvm available inside the VM"

echo "3. Kata + k3s inside the VM"
limactl shell "$VM" -- sudo bash -s < "$here/vm-setup.sh"

cat <<EOF

Done. Next (from tools/ming-call-sandbox):
  ./setup.sh                          if you haven't yet: .env, bot login, LiveKit
  docker rm -f ming-call-sandbox      stop the Docker bot if it runs (same ports)
  ./kata/up.sh                        start the bot in a Kata microVM
  ./autojoin.sh                       send it into every new call
  ./test.sh                           run the end-to-end checks
Stop the VM when you're done: limactl stop $VM
EOF

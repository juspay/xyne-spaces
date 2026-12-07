#!/bin/bash
# Runs inside the Lima VM as root (kata/up.sh pipes it in): Kata Containers + k3s, tuned for
# Apple's nested virtualization. Safe to re-run.
set -euo pipefail
KATA_VERSION=4.1.0          # what claw deploys (deployment/argocd/root/values.yaml)
KATA_ARCHIVE="kata-go-static-$KATA_VERSION-arm64.tar.zst"
KATA_SHA256=9008fa1acdc6e9f5c86e9f4fa0e22dbaf09106f8ddc62383bfcb7cfa0df42ff3   # Kata publishes none; this is the tested download
K3S_VERSION=v1.37.3+k3s1
say() { echo "  [vm] $*"; }

export DEBIAN_FRONTEND=noninteractive
# Only when missing: the install hook restarts the VM's network services, which upsets DNS for a while.
dpkg -s zstd socat curl >/dev/null 2>&1 || { apt-get -qq update >/dev/null && apt-get -qq install -y zstd socat curl >/dev/null; }
say "packages ok"

# ---- Kata (the Go runtime + QEMU; the archive carries QEMU, the guest kernel and the guest image)
if [ "$(cat /opt/kata/.installed-version 2>/dev/null)" != "$KATA_VERSION" ]; then
  say "downloading Kata $KATA_VERSION (~550 MB)"
  curl -fsSL -o /tmp/kata.tar.zst "https://github.com/kata-containers/kata-containers/releases/download/$KATA_VERSION/$KATA_ARCHIVE"
  echo "$KATA_SHA256  /tmp/kata.tar.zst" | sha256sum -c --quiet -
  tar --zstd -xf /tmp/kata.tar.zst -C / && rm -f /tmp/kata.tar.zst
  echo "$KATA_VERSION" > /opt/kata/.installed-version
fi
# containerd finds a runtime's shim by name: runtime_type io.containerd.kata-go.v2 -> containerd-shim-kata-go-v2
ln -sf /opt/kata/bin/containerd-shim-kata-v2 /usr/local/bin/containerd-shim-kata-go-v2
say "Kata $KATA_VERSION installed"

# Settings that make Kata work under Apple's nested virtualization (found by testing on an M4 Pro):
#   firmware = ""             boot the kernel directly; with UEFI firmware the guest hangs about 40% of starts
#   pci=nomsi                 the emulated GIC ITS loses MSI interrupts, so devices stall; use legacy interrupts
#   cpu_features = ""         QEMU rejects the default "pmu=off" on Apple's virtual CPU
#   enable_hugepages = true   each first touch of a 4 KB guest page costs ~0.5 ms nested; 2 MB pages make it ~100x faster
#   disable_image_nvdimm      attach the guest image as a plain virtio disk
#   2 vCPUs, 3 GB             the microVM's base size; a pod's memory limit is added on top
mkdir -p /etc/kata-containers
C=/etc/kata-containers/configuration.toml
cp /opt/kata/share/defaults/kata-containers/configuration-qemu.toml "$C"
sed -i -E \
  -e 's|^firmware *=.*|firmware = ""|' \
  -e 's|^cpu_features *=.*|cpu_features = ""|' \
  -e 's|^(kernel_params *= *"[^"]*)"|\1 pci=nomsi"|' \
  -e 's|^default_vcpus *=.*|default_vcpus = 2|' \
  -e 's|^default_memory *=.*|default_memory = 3072|' \
  -e 's|^#? *disable_image_nvdimm *=.*|disable_image_nvdimm = true|' \
  -e 's|^#? *enable_hugepages *=.*|enable_hugepages = true|' \
  "$C"
say "Kata configured ($C)"

# Huge pages back the microVMs' memory: 3600 x 2 MB = 7 GB, enough for two 3 GB sandboxes.
echo "vm.nr_hugepages = 3600" > /etc/sysctl.d/90-kata-hugepages.conf
sysctl -q -p /etc/sysctl.d/90-kata-hugepages.conf
say "huge pages: $(grep HugePages_Total /proc/meminfo | awk '{print $2}') x 2 MB"

# ---- k3s. Under Kubernetes a pod's network exists before its VM boots, so Kata attaches the network
# card at boot. (With plain nerdctl it would hot-plug it, which doesn't work on this ARM setup.)
if ! command -v k3s >/dev/null; then
  say "installing k3s $K3S_VERSION"
  curl -sfL https://get.k3s.io | INSTALL_K3S_VERSION="$K3S_VERSION" \
    INSTALL_K3S_EXEC="--disable traefik --disable metrics-server --write-kubeconfig-mode 644" sh - >/dev/null
fi
T=/var/lib/rancher/k3s/agent/etc/containerd/config-v3.toml.tmpl
mkdir -p "$(dirname "$T")"
cat > "$T.new" <<'EOF'
{{ template "base" . }}

# Kata: Go runtime + QEMU, configured by /etc/kata-containers/configuration.toml
[plugins.'io.containerd.cri.v1.runtime'.containerd.runtimes.kata]
  runtime_type = "io.containerd.kata-go.v2"
  privileged_without_host_devices = true
  pod_annotations = ["io.katacontainers.*"]
EOF
if ! cmp -s "$T.new" "$T"; then mv "$T.new" "$T"; systemctl restart k3s; else rm -f "$T.new"; fi
for _ in $(seq 1 90); do k3s kubectl get nodes 2>/dev/null | grep -q " Ready" && break; sleep 2; done
k3s kubectl apply -f - >/dev/null <<'EOF'
apiVersion: node.k8s.io/v1
kind: RuntimeClass
metadata: { name: kata }
handler: kata
---
# The name Claw's sandbox templates use (claw-deployments/kata-infra/02-sandbox-template.yaml).
apiVersion: node.k8s.io/v1
kind: RuntimeClass
metadata: { name: kata-qemu }
handler: kata
EOF
say "k3s ready with the 'kata' and 'kata-qemu' RuntimeClasses"

# Lima's DNS takes ~2 s to answer AAAA queries, so CoreDNS gives up and returns SERVFAIL, which
# musl-based images (Alpine) treat as a failed lookup. The VM has no IPv6: answer AAAA at once, empty.
k3s kubectl apply -f - >/dev/null <<'EOF'
apiVersion: v1
kind: ConfigMap
metadata: { name: coredns-custom, namespace: kube-system }
data:
  ipv4-only.override: |
    template ANY AAAA {
      rcode NOERROR
    }
EOF
k3s kubectl rollout restart deployment/coredns -n kube-system >/dev/null
k3s kubectl rollout status deployment/coredns -n kube-system --timeout=120s >/dev/null
say "CoreDNS answers AAAA locally"

# ---- smoke test: a pod in a Kata microVM, with networking
k3s kubectl delete pod kata-smoke --ignore-not-found --wait=true >/dev/null
k3s kubectl apply -f - >/dev/null <<'EOF'
apiVersion: v1
kind: Pod
metadata: { name: kata-smoke }
spec:
  runtimeClassName: kata
  restartPolicy: Never
  containers:
    - name: t
      image: docker.io/library/alpine:3.20
      command: ["sh", "-c", "echo kernel=$(uname -r) vcpus=$(nproc); wget -qO /dev/null -T 8 http://example.com && echo network=ok"]
EOF
phase=""
for _ in $(seq 1 60); do phase=$(k3s kubectl get pod kata-smoke -o jsonpath='{.status.phase}'); [ "$phase" = Succeeded ] || [ "$phase" = Failed ] && break; sleep 3; done
out=$(cat /var/log/pods/default_kata-smoke_*/t/*.log 2>/dev/null | sed -E 's/^[^ ]+ (stdout|stderr) F //' | tr '\n' ' ')
k3s kubectl delete pod kata-smoke --ignore-not-found --wait=false >/dev/null
if [ "$phase" = Succeeded ] && echo "$out" | grep -q "network=ok"; then say "smoke test passed: $out (VM kernel: $(uname -r))"
else say "smoke test FAILED (phase=$phase): $out"; exit 1; fi

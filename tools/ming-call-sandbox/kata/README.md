# Running the sandbox in a Kata microVM (Mac)

The default sandbox is a Docker container with host networking: isolated from your files and devices,
but not from your Mac's network. This folder runs the same image the way claw runs its sandboxes:
in a **Kata Containers microVM** (its own kernel), scheduled by Kubernetes.

```
Mac ── Lima VM (Ubuntu, nested virtualization, /dev/kvm)
        └─ k3s ── pod (runtimeClassName: kata) ── Kata microVM ── the bot
```

Needs an Apple **M3 or newer** on **macOS 15+** (nested virtualization), Homebrew and Docker.

## Use it

```bash
cd tools/ming-call-sandbox
./kata/setup-kata.sh            # once: Lima VM, Kata 4.1.0, k3s, smoke test (~10 min)
docker rm -f ming-call-sandbox  # the Docker bot uses the same ports
./kata/up.sh                    # build the image, load it into k3s, start the bot pod
./autojoin.sh                   # unchanged: the control API is still on localhost:7700
./test.sh                       # end-to-end checks
```

The bot's screen is still at http://localhost:6080/vnc.html. Stop the VM with `limactl stop ming-kata`.

## How it's wired

- `lima.yaml`: the VM (vz, nested virtualization, 6 CPUs, 12 GB, nothing mounted from the Mac).
- `vm-setup.sh`: runs inside the VM. Installs Kata 4.1.0 (the version claw deploys, checksum-pinned),
  writes `/etc/kata-containers/configuration.toml`, reserves huge pages, installs k3s and adds the
  `kata` RuntimeClass, then runs a smoke-test pod.
- `ming-bot.yaml`: the pod and its Service. With no host networking, the entrypoint forwards
  `localhost:7880/7881` (and UDP 7882) to the Mac (`192.168.5.2` from inside Lima), so the agent
  reaches the dev LiveKit at the same `ws://localhost:7880` as in Docker.
- `up.sh`: builds and imports the image, creates the `ming-bot-env` Secret from `../.env`, starts the
  pod, and forwards the VM's `localhost:7700/6080` to it (Lima carries those to the Mac).

## What it took to make Kata work under Apple's nested virtualization

Each of these was found by testing on an M4 Pro; `vm-setup.sh` applies all of them.

| Problem | Symptom | Setting |
|---|---|---|
| QEMU rejects `pmu=off` on Apple's virtual CPU | VM exits at once (`host-arm-cpu.pmu not found`) | `cpu_features = ""` |
| The emulated GIC ITS loses MSI interrupts | guest hangs on disk I/O, RCU stalls, agent never answers | kernel `pci=nomsi` |
| Booting through UEFI firmware (AAVMF) | ~40% of starts hang ("timed out connecting to vsock") | `firmware = ""` (direct kernel boot) |
| Nested stage-2 page faults cost ~0.5 ms per 4 KB page | everything ~100x slower (Node took minutes to start) | `enable_hugepages = true` + `vm.nr_hugepages` |
| Network cards can't be hot-plugged on this ARM setup | "netlink: No such device" with nerdctl | use Kubernetes: the pod network exists before the VM, so the card is attached at boot |

With these, starts were 15/15 reliable, and the microVM runs about 2-3x slower than Docker.
Not used: the Rust runtime (`runtime-rs`, always hot-plugs the network card onto a PCI bridge) and
Cloud Hypervisor (hangs here even with the fixes).

## Known gaps

- The first page load in a cold microVM can take over 30 s.
- `kubectl logs` / `exec` time out (the API server can't reach the kubelet inside Lima); read logs
  with `limactl shell ming-kata -- sudo k3s crictl logs <container>` instead.
- Calls must be unencrypted (`LOCAL_DISABLE_CALL_E2EE=true` in the backend), as in Docker (see the main README).

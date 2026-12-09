/**
 * Golden-snapshot clone-rate spreading via template rotation.
 *
 * GCP rate-limits CreateVolume (PVC-from-snapshot restore) operations
 * PER SOURCE SNAPSHOT (`RESOURCE_OPERATION_RATE_EXCEEDED: Too frequent
 * operations from the source resource`). xyne-spaces is the highest-load
 * pool, so its many concurrent claims/warm-pool refills clone one snapshot
 * past that per-snapshot ceiling and storm.
 *
 * Fix: run N identical goldens (same content, N independent GCP snapshots),
 * each behind its own SandboxTemplate + SandboxWarmPool, and round-robin
 * claims across them. The per-snapshot op-rate then divides by N → N× the
 * effective clone ceiling. This does NOT change sandbox content — every
 * variant is baked from the same source, so which one a claim lands on is
 * irrelevant to the agent.
 *
 * Infra side (claw-deployments/kata-infra/xyne-spaces/): N templates named
 * `<base>-a|-b|-c|-d`, each with dataSource → its own snapshot, each with a
 * warmpool. Keep this list in sync with the deployed template names.
 */

/** base template name → its rotation variants (identical goldens, N snapshots). */
const ROTATION_SETS: Record<string, readonly string[]> = {
  // 6-way (a-f), widened from 4 on 2026-09-02. e/f were tried on 2026-08-31 and
  // pulled the same day, but for a reason that no longer applies: `cursors`
  // defaulted to 0, so every claw pod began its round-robin at `a` and never
  // reached the tail. Measured with the 6-way set in place:
  //   rot-a 4 PVCs, rot-b 4, rot-c 3, rot-d 1, rot-e 0, rot-f 0
  // The two newest variants took ZERO traffic while a/b/c throttled. That is
  // fixed — the cursor now seeds at a random offset (see `cursors` below) — so
  // added variants actually receive clones.
  //
  // CORRECTION (2026-09-02): an earlier version of this comment claimed failed
  // clones retry "every 12-30s with no backoff". That is wrong. The CSI
  // external-provisioner DOES back off exponentially; gaps of 5m+ were observed
  // between retries on a stuck PVC. Do not go hunting for a missing backoff.
  //
  // What actually sustains a storm: a failed clone retries FOREVER, and every
  // attempt counts against the source snapshot's GCP operation limit. One PVC
  // that has been retrying for ~40 min will re-throttle a brand-new snapshot
  // within minutes of it becoming ready. Two consequences, both learned the
  // hard way on 2026-09-02:
  //   1. Rotating snapshots UNDER THE SAME NAME hands the fresh resource
  //      straight back to the stuck clients. Rotate to NEW names, or drain
  //      first. A snapshot with a new name that nothing was waiting on bound in
  //      ~25s while same-name rotations kept failing.
  //   2. Stuck PVCs must be DELETED. They never recover on their own, and while
  //      they exist no amount of added capacity helps.
  // More variants divide the per-snapshot rate; they do not cap retries. The
  // real fix is for a clone that has failed N times to be recreated rather than
  // retried indefinitely — until that exists, a big enough burst still wins.
  "agent-workspace-gvisor-template": [
    "agent-workspace-gvisor-template-a",
    "agent-workspace-gvisor-template-b",
    "agent-workspace-gvisor-template-c",
    "agent-workspace-gvisor-template-d",
    "agent-workspace-gvisor-template-e",
    "agent-workspace-gvisor-template-f",
  ],
  // euler: 6-way (a-f), widened from 4 on 2026-10-08. Before that 4-way (a-d),
  // widened from 2 on 2026-09-08 — the previous comment said
  // "add c/d if it still throttles", and it did. On 2026-09-08 euler had 46 of
  // the cluster's 64 queued claims, both rot-a and rot-b (21 days old) throttled,
  // and every claim cold-cloning because the warm pools had been scaled to 0.
  // Earlier history: 5 storms between 2026-08-11 and 2026-08-18, every one a
  // RESOURCE_OPERATION_RATE_EXCEEDED on whatever single snapshot it pointed at.
  //
  // ⚠️ euler has the LARGEST clones in the cluster (200Gi vs xyne-spaces' 100Gi),
  // so each variant costs real snapshot storage. 6 is a deliberate stopping
  // point: past that, prefer fixing the retry behaviour over buying sources.
  //
  // WARM POOLS MATTER MORE THAN VARIANTS HERE. A claim that adopts a warm pod
  // reuses an existing PVC and performs NO restore. A claim with no warm pod to
  // adopt clones from the snapshot. Euler's 2026-09-08 storm was not caused by
  // claim volume alone — it was 46 claims against pools sitting at replicas=0,
  // so every single one became a restore. Never leave these pools at 0.
  //
  // Infra side is created by:
  //   BASE_TEMPLATE=euler-workspace-template BASE_WARMPOOL=euler-warmpool \
  //   GOLDEN_PVC=euler-golden-pvc SNAP_PREFIX=euler-golden-snap-rot \
  //   VARIANTS="a b c d e f" bash claw-deployments/kata-infra/xyne-spaces/rotation-setup.sh
  "euler-workspace-template": [
    "euler-workspace-template-a",
    "euler-workspace-template-b",
    "euler-workspace-template-c",
    "euler-workspace-template-d",
    "euler-workspace-template-e",
    "euler-workspace-template-f",
  ],
  // upi: 4-way. Its load is BURSTY rather than steady — newton-doctor fans out
  // ~30 concurrent threads, and on 2026-08-11 that single burst stormed the one
  // snapshot. Clones are 100Gi (half euler's), so four variants cost ~$10/mo in
  // snapshot storage — cheap for 4x the clone ceiling against a fan-out that
  // arrives all at once and cannot be smoothed by a longer warm window.
  //
  // Infra side:
  //   BASE_TEMPLATE=upi-workspace-template BASE_WARMPOOL=upi-warmpool \
  //   GOLDEN_PVC=upi-golden-pvc SNAP_PREFIX=upi-golden-snap-rot \
  //   VARIANTS="a b c d" bash claw-deployments/kata-infra/xyne-spaces/rotation-setup.sh
  "upi-workspace-template": [
    "upi-workspace-template-a",
    "upi-workspace-template-b",
    "upi-workspace-template-c",
    "upi-workspace-template-d",
  ],
  // credit: 2-way. Stormed FOUR times on 2026-08-25 alone, every one a
  // RESOURCE_OPERATION_RATE_EXCEEDED on whichever single snapshot it pointed at
  // (v8 -> auto-20260825 -> auto-20260825b). Cutting a fresh snapshot bought
  // under an hour each time: the limit is per SOURCE snapshot, and a failed
  // clone retries every 12-30s, so once you cross the ceiling the retry traffic
  // alone holds you above it — measured 8 distinct PVCs still hammering one
  // snapshot with every credit pool already scaled to 0. Clones are 200Gi like
  // euler's, so start at a/b — the cheapest change that halves the per-snapshot
  // restore rate. Add c/d if it still throttles under Credit Doctor fan-out.
  //
  // Infra side is created by:
  //   BASE_TEMPLATE=credit-workspace-template BASE_WARMPOOL=credit-warmpool \
  //   GOLDEN_PVC=credit-golden-pvc SNAP_PREFIX=credit-golden-snap-rot \
  //   VARIANTS="a b" bash claw-deployments/kata-infra/xyne-spaces/rotation-setup.sh
  "credit-workspace-template": [
    "credit-workspace-template-a",
    "credit-workspace-template-b",
  ],
  // hyperswitch: 2-way. Stormed THREE times in 24h on 2026-08-26/27, each a
  // RESOURCE_OPERATION_RATE_EXCEEDED on whichever single snapshot it pointed at
  // (v6 -> v7 -> v8). Cutting a fresh snapshot bought roughly one working pod
  // each time before the new snapshot's budget went too — measured: v8 was 20
  // minutes old with three PVCs already throttled on it. Claim volume is LOW
  // (2 claims/hour), so this is not load: it is the retry loop. A failed clone
  // retries every 12-30s, and the unlettered pool kept spawning replacements
  // that could not bind, so retry traffic alone held the source above its
  // ceiling. Rotation breaks that by giving retries a different snapshot.
  //
  // Clones are 80Gi (vs euler/credit at 200Gi), so a/b is cheap; add c/d if
  // Doc Agent fan-out starts arriving concurrently.
  //
  // Infra side is created by:
  //   BASE_TEMPLATE=hyperswitch-workspace-template BASE_WARMPOOL=hyperswitch-warmpool \
  //   GOLDEN_PVC=hyperswitch-golden-pvc SNAP_PREFIX=hyperswitch-golden-snap-rot \
  //   VARIANTS="a b" bash claw-deployments/kata-infra/xyne-spaces/rotation-setup.sh
  // xyne-cli: 2-way. NOT over-provisioning -- the warmpool is replicas:1. On
  // 2026-08-31 SEVEN concurrent LIVE sessions (pods carrying claim-uid) each
  // CoW-cloned the single xyne-cli-golden-snap-v7, blew the per-source ceiling
  // with RESOURCE_OPERATION_RATE_EXCEEDED, and the 12-30s clone retries then
  // held it there: 6 of 8 pods stuck Pending with unbound PVCs, which reads as
  // "no node capacity" but is purely the snapshot op-rate.
  //
  // Clones are 20Gi -- the SMALLEST golden in the cluster -- so a/b is the
  // cheapest rotation set we run. Add c/d if concurrent CLI usage keeps growing.
  //
  // Infra side is created by:
  //   BASE_TEMPLATE=xyne-cli-workspace-template BASE_WARMPOOL=xyne-cli-warmpool \
  //   GOLDEN_PVC=xyne-cli-golden-pvc SNAP_PREFIX=xyne-cli-golden-snap-rot \
  //   VARIANTS="a b" bash claw-deployments/kata-infra/xyne-spaces/rotation-setup.sh
  "xyne-cli-workspace-template": [
    "xyne-cli-workspace-template-a",
    "xyne-cli-workspace-template-b",
  ],
  "hyperswitch-workspace-template": [
    "hyperswitch-workspace-template-a",
    "hyperswitch-workspace-template-b",
  ],
};

// Per-base round-robin cursor. Process-local (each claw pod has its own), which
// is fine — independent cursors across pods still spread clones across the N
// snapshots. Not persisted; a restart just resumes from 0.
const cursors: Record<string, number> = {};

/**
 * Round-robin the next rotation variant for `base`. If `base` has no rotation
 * set configured, returns it unchanged (non-rotated templates are untouched).
 */
export function rotateTemplate(base: string): string {
  // own members only, as in isSameTemplateFamily below
  const variants = Object.hasOwn(ROTATION_SETS, base) ? ROTATION_SETS[base] : undefined;
  if (!variants || variants.length === 0) return base;
  // Seed at a random offset rather than 0 — see the note on `cursors` above.
  const n = cursors[base] ?? Math.floor(Math.random() * variants.length);
  cursors[base] = n + 1;
  return variants[n % variants.length]!;
}

/**
 * True when `candidate` is `base` itself OR any rotation variant of `base`.
 * Session reuse compares the cached session's template against the config's
 * base template; because a live session was created on a ROTATED variant
 * (e.g. `<base>-c`), a plain `===` would never match and would force a
 * needless recreate every turn. This treats the whole family as equivalent.
 */
export function isSameTemplateFamily(candidate: string | undefined, base: string): boolean {
  if (!candidate) return false;
  if (candidate === base) return true;
  // own members only: a template named like something every object has ("constructor") has no variants
  const variants = Object.hasOwn(ROTATION_SETS, base) ? ROTATION_SETS[base] : undefined;
  return !!variants && variants.includes(candidate);
}

/** Every template with a rotation set, base names and variants alike. */
export function rotatedTemplateNames(): string[] {
  return Object.entries(ROTATION_SETS).flatMap(([base, variants]) => [base, ...variants]);
}

/** Only the numbered variants, not their base names. */
export function rotationVariantNames(): string[] {
  return Object.values(ROTATION_SETS).flat();
}

import { errMsg } from "../lib/errors.js";
import { HindsightRequestError, isUserBankId } from "xyne-claw-shared";
import { createLogger, createTraceId } from "../logger.js";

const logger = createLogger("memory-hygiene", createTraceId());

const DUPLICATE_THRESHOLD = 0.99;
const DEFAULT_MAX_COLLAPSED_PER_RUN = 2_000;
const MAX_ACTIVE_INGEST_OPERATIONS = 50;
const MAX_CONSECUTIVE_INVALIDATION_FAILURES = 25;

export interface DuplicateLinkRow {
  fromUnitId: string;
  toUnitId: string;
  linkType: string;
  weight: number;
  fromFactType: string;
  toFactType: string;
  fromCreatedAt: Date | string;
  toCreatedAt: Date | string;
}

export interface DuplicateCluster {
  canonical: string;
  dups: string[];
  size: number;
}

/**
 * Cluster near-identical facts using Hindsight's semantic-link graph.
 * The oldest fact is retained as canonical; an id tie-break keeps output
 * deterministic when two facts have the same creation timestamp.
 */
export function clusterDuplicateLinks(
  rows: DuplicateLinkRow[],
  threshold = DUPLICATE_THRESHOLD,
): DuplicateCluster[] {
  const parent = new Map<string, string>();
  const createdAt = new Map<string, number>();

  const find = (id: string): string => {
    if (!parent.has(id)) parent.set(id, id);
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root)!;
    let current = id;
    while (current !== root) {
      const next = parent.get(current)!;
      parent.set(current, root);
      current = next;
    }
    return root;
  };

  const union = (left: string, right: string): void => {
    const leftRoot = find(left);
    const rightRoot = find(right);
    if (leftRoot !== rightRoot) parent.set(leftRoot, rightRoot);
  };

  for (const row of rows) {
    if (
      row.linkType !== "semantic" ||
      row.weight < threshold ||
      row.fromFactType === "observation" ||
      row.toFactType === "observation"
    ) {
      continue;
    }
    createdAt.set(row.fromUnitId, new Date(row.fromCreatedAt).getTime());
    createdAt.set(row.toUnitId, new Date(row.toCreatedAt).getTime());
    union(row.fromUnitId, row.toUnitId);
  }

  const membersByRoot = new Map<string, string[]>();
  for (const id of parent.keys()) {
    const root = find(id);
    const members = membersByRoot.get(root) ?? [];
    members.push(id);
    membersByRoot.set(root, members);
  }

  const clusters: DuplicateCluster[] = [];
  for (const members of membersByRoot.values()) {
    if (members.length < 2) continue;
    members.sort((left, right) => {
      const timeDelta = (createdAt.get(left) ?? Number.MAX_SAFE_INTEGER) -
        (createdAt.get(right) ?? Number.MAX_SAFE_INTEGER);
      return timeDelta || left.localeCompare(right);
    });
    clusters.push({ canonical: members[0]!, dups: members.slice(1), size: members.length });
  }
  clusters.sort(
    (left, right) => right.size - left.size || left.canonical.localeCompare(right.canonical),
  );
  return clusters;
}

function positiveInteger(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * Bank ids from MEMORY_HYGIENE_BANK_ALLOWLIST (comma-separated); none when
 * unset. Personal (Digital Twin) banks are dropped even when listed: a user's
 * facts are theirs to curate.
 */
export function configuredBanks(): string[] {
  const configured = process.env["MEMORY_HYGIENE_BANK_ALLOWLIST"] ?? "";
  const banks = [...new Set(configured.split(",").map((bank) => bank.trim()).filter(Boolean))];
  return banks.filter((bank) => {
    if (!isUserBankId(bank)) return true;
    logger.warn("[memory-hygiene] Personal bank excluded from hygiene — refusing", { bank });
    return false;
  });
}

interface HindsightConnection {
  url: string;
  tenant: string;
  apiKey: string;
}

function hindsightConnection(): HindsightConnection {
  return {
    url: process.env["HINDSIGHT_URL"] ?? "",
    tenant: process.env["HINDSIGHT_TENANT"] ?? "default",
    apiKey: process.env["HINDSIGHT_API_KEY"] ?? "",
  };
}

function authHeaders(connection: HindsightConnection): Record<string, string> {
  return {
    "Content-Type": "application/json",
    ...(connection.apiKey ? { Authorization: `Bearer ${connection.apiKey}` } : {}),
  };
}

/**
 * The hygiene inputs for one bank — ingest backlog, near-duplicate links and
 * fact counts — read from the memory backend's id-only hygiene routes.
 */
export interface HygieneStore {
  connection: HindsightConnection;
  countActiveIngestOperations(bank: string): Promise<number>;
  loadDuplicateLinks(bank: string): Promise<DuplicateLinkRow[]>;
  loadNoveltyReport(bank: string): Promise<{ totalFacts: number; added24h: number }>;
}

const HYGIENE_ROUTE_TIMEOUT_MS = 30_000;

async function hygieneGet<T>(
  connection: HindsightConnection,
  route: string,
  params: Record<string, string>,
): Promise<T> {
  const response = await fetch(`${connection.url}/ext/xyne/hygiene/${route}?${new URLSearchParams(params).toString()}`, {
    method: "GET",
    headers: authHeaders(connection),
    signal: AbortSignal.timeout(HYGIENE_ROUTE_TIMEOUT_MS),
  });
  if (!response.ok) {
    void response.body?.cancel().catch(() => undefined);
    throw new HindsightRequestError(`hygiene ${route}`, response.status);
  }
  return (await response.json()) as T;
}

function finiteCount(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

export function httpStore(conn: HindsightConnection = hindsightConnection()): HygieneStore {
  const connection = { ...conn, url: conn.url.replace(/\/+$/, "") };
  return {
    connection,
    async countActiveIngestOperations(bank) {
      const body = await hygieneGet<{ count?: unknown }>(connection, "active-ingest", { bank_id: bank });
      return finiteCount(body.count);
    },
    async loadDuplicateLinks(bank) {
      const body = await hygieneGet<{ links?: DuplicateLinkRow[] }>(connection, "duplicate-links", {
        bank_id: bank,
        min_weight: String(DUPLICATE_THRESHOLD),
      });
      return Array.isArray(body.links) ? body.links : [];
    },
    async loadNoveltyReport(bank) {
      const body = await hygieneGet<{ totalFacts?: unknown; added24h?: unknown }>(connection, "fact-counts", {
        bank_id: bank,
      });
      return { totalFacts: finiteCount(body.totalFacts), added24h: finiteCount(body.added24h) };
    },
  };
}

async function invalidateDuplicate(
  connection: HindsightConnection,
  bank: string,
  cluster: DuplicateCluster,
  duplicateId: string,
): Promise<void> {
  const url = `${connection.url}/v1/${encodeURIComponent(connection.tenant)}/banks/${encodeURIComponent(bank)}/memories/${encodeURIComponent(duplicateId)}`;
  const response = await fetch(url, {
    method: "PATCH",
    headers: authHeaders(connection),
    body: JSON.stringify({
      state: "invalidated",
      reason: `collapsed duplicate of ${cluster.canonical} (cluster size ${cluster.size}, threshold ${DUPLICATE_THRESHOLD})`,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    void response.body?.cancel().catch(() => undefined);
    throw new HindsightRequestError("invalidate", response.status);
  }
}

export async function collapseDuplicates(
  store: HygieneStore,
  bank: string,
  remainingRunCapacity: number,
): Promise<{ collapsed: number; attempted: number }> {
  const activeOperations = await store.countActiveIngestOperations(bank);
  if (activeOperations > MAX_ACTIVE_INGEST_OPERATIONS) {
    logger.warn("[memory-hygiene] Duplicate collapse skipped — large ingest is active", {
      bank,
      activeOperations,
      maximumAllowed: MAX_ACTIVE_INGEST_OPERATIONS,
    });
    return { collapsed: 0, attempted: 0 };
  }
  if (remainingRunCapacity <= 0) {
    logger.warn("[memory-hygiene] Duplicate collapse skipped — nightly run cap reached", { bank });
    return { collapsed: 0, attempted: 0 };
  }

  const clusters = clusterDuplicateLinks(await store.loadDuplicateLinks(bank));
  let collapsed = 0;
  let attempted = 0;
  let failed = 0;
  let consecutiveFailures = 0;
  let aborted = false;
  collapseLoop: for (const cluster of clusters) {
    for (const duplicateId of cluster.dups) {
      if (attempted >= remainingRunCapacity) break;
      attempted += 1;
      try {
        await invalidateDuplicate(store.connection, bank, cluster, duplicateId);
        collapsed += 1;
        consecutiveFailures = 0;
      } catch (err) {
        failed += 1;
        consecutiveFailures += 1;
        if (failed <= 3) {
          logger.error("[memory-hygiene] Duplicate invalidation failed", {
            bank,
            duplicateId,
            canonical: cluster.canonical,
            err: errMsg(err),
          });
        }
        if (consecutiveFailures >= MAX_CONSECUTIVE_INVALIDATION_FAILURES) {
          aborted = true;
          logger.error("[memory-hygiene] Aborting duplicate collapse after consecutive invalidation failures", {
            bank,
            consecutiveFailures,
            attempted,
          });
          break collapseLoop;
        }
      }
    }
    if (attempted >= remainingRunCapacity) break;
  }
  const availableDuplicates = clusters.reduce((total, cluster) => total + cluster.dups.length, 0);
  logger.info("[memory-hygiene] Duplicate collapse complete", {
    bank,
    threshold: DUPLICATE_THRESHOLD,
    clusters: clusters.length,
    attempted,
    collapsed,
    failed,
    aborted,
    capped: availableDuplicates > attempted,
  });
  return { collapsed, attempted };
}

/** Run the Hindsight-specific hygiene pass. Banks and all steps are sequential. */
export async function runNightlyMemoryHygiene(): Promise<void> {
  const connection = hindsightConnection();
  if (!connection.url.trim()) {
    logger.warn("[memory-hygiene] Nightly hygiene skipped — HINDSIGHT_URL is unset");
    return;
  }
  const banks = configuredBanks();
  if (banks.length === 0) {
    logger.info("[memory-hygiene] Nightly hygiene skipped — MEMORY_HYGIENE_BANK_ALLOWLIST names no banks");
    return;
  }

  const store = httpStore(connection);
  const maxPerRun = positiveInteger(
    process.env["COLLAPSE_MAX_PER_RUN"],
    DEFAULT_MAX_COLLAPSED_PER_RUN,
  );
  let attemptedAcrossRun = 0;

  for (const bank of banks) {
    let collapsedThisRun = 0;

    try {
      const collapse = await collapseDuplicates(store, bank, maxPerRun - attemptedAcrossRun);
      collapsedThisRun = collapse.collapsed;
      attemptedAcrossRun += collapse.attempted;
    } catch (err) {
      logger.error("[memory-hygiene] Duplicate collapse failed", {
        bank,
        err: errMsg(err),
      });
    }

    try {
      const novelty = await store.loadNoveltyReport(bank);
      logger.info("[memory-hygiene] novelty-rate", { bank, ...novelty, collapsedThisRun });
    } catch (err) {
      logger.error("[memory-hygiene] Novelty report failed", {
        bank,
        err: errMsg(err),
      });
    }
  }
}

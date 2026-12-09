/**
 * LLM endpoints need an org admin's approval. A provider credential may carry a custom base URL
 * (its key is sealed with that URL, provider-credential-vault.ts); a run's prompts and the key go
 * there. So a URL that is not the provider's own endpoint or the platform's LiteLLM is usable only
 * once an admin of the credential's org approved its origin (llm_endpoints):
 *   - saving one files a request (requestLlmEndpoint) and skips the key check against it;
 *   - runs skip a credential whose endpoint is not approved (buildProviderConfig);
 *   - model listing and key verification refuse it (assertLlmEndpointUsable).
 * Approval is by origin (scheme://host[:port]) and holds in that org only.
 */
import { prisma } from "../db.js";
import { CONFIG } from "../config.js";
import { writeAuditLog } from "./audit.js";
import { providerBaseUrl } from "./providers.js";
import { createLogger } from "../logger.js";

const log = createLogger("llm-endpoints");

export type LlmEndpointStatus = "approved" | "pending" | "rejected";

/** scheme://host[:port], lowercase; undefined for something that is not a URL. */
export function endpointOrigin(url: string): string | undefined {
  try {
    return new URL(url).origin.toLowerCase();
  } catch {
    return undefined;
  }
}

/** The providers' own endpoints and the platform's LiteLLM: usable in every org without a request. */
function builtinOrigins(): Set<string> {
  const urls = [
    providerBaseUrl("claude", {}),
    providerBaseUrl("codex", {}),
    providerBaseUrl("codex", { authType: "oauth_token" }),
    providerBaseUrl("copilot", {}),
    providerBaseUrl("openrouter", {}),
    "https://api.githubcopilot.com",
    CONFIG.litellmBaseUrl,
  ];
  return new Set(urls.map(endpointOrigin).filter((o): o is string => !!o));
}

const CACHE_MS = 30_000;
const cache = new Map<string, { at: number; approved: Set<string> }>();

async function approvedOrigins(orgId: string): Promise<Set<string>> {
  const hit = cache.get(orgId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.approved;
  const rows = await prisma.llmEndpoint.findMany({ where: { orgId, status: "approved" }, select: { origin: true } });
  const approved = new Set(rows.map((r) => r.origin));
  cache.set(orgId, { at: Date.now(), approved });
  return approved;
}

/** Whether a URL's origin may receive a key and a run's prompts in this org. */
export async function isLlmEndpointApproved(orgId: string, url: string): Promise<boolean> {
  const origin = endpointOrigin(url);
  if (!origin) return false;
  if (builtinOrigins().has(origin)) return true;
  return (await approvedOrigins(orgId)).has(origin);
}

/** Where a credential's key would actually go (the provider decides, e.g. Codex OAuth ignores it). */
export function effectiveLlmEndpoint(provider: string, baseUrl: string | null | undefined, authType?: string | null): string {
  return providerBaseUrl(provider, { baseUrl: baseUrl ?? undefined, authType: authType ?? undefined });
}

/** Model listing and key verification: refuse an endpoint this org has not approved. */
export async function assertLlmEndpointUsable(orgId: string, provider: string, baseUrl: string | null | undefined, authType?: string | null): Promise<void> {
  const target = effectiveLlmEndpoint(provider, baseUrl, authType);
  if (!(await isLlmEndpointApproved(orgId, target))) {
    throw new LlmEndpointNotApprovedError(endpointOrigin(target) ?? target);
  }
}

export class LlmEndpointNotApprovedError extends Error {
  constructor(readonly origin: string) {
    super(`The LLM endpoint ${origin} is waiting for an org admin's approval`);
    this.name = "LlmEndpointNotApprovedError";
  }
}

/**
 * A custom base URL being saved in an org: approved already, or a request is filed (once per
 * origin and org). An org admin's own save approves it. A rejected origin stays rejected.
 */
export async function requestLlmEndpoint(
  orgId: string,
  provider: string,
  baseUrl: string | null | undefined,
  authType: string | null | undefined,
  userId: string,
  requesterIsAdmin: boolean,
): Promise<LlmEndpointStatus> {
  const target = effectiveLlmEndpoint(provider, baseUrl, authType);
  if (await isLlmEndpointApproved(orgId, target)) return "approved";
  const origin = endpointOrigin(target);
  if (!origin) return "rejected";

  const existing = await prisma.llmEndpoint.findUnique({ where: { orgId_origin: { orgId, origin } } });
  if (existing?.status === "rejected") return "rejected";
  if (existing && !requesterIsAdmin) return existing.status as LlmEndpointStatus;

  if (requesterIsAdmin) {
    await prisma.llmEndpoint.upsert({
      where: { orgId_origin: { orgId, origin } },
      create: { orgId, origin, status: "approved", requestedByUserId: userId, reviewedByUserId: userId, reviewedAt: new Date() },
      update: { status: "approved", reviewedByUserId: userId, reviewedAt: new Date() },
    });
    cache.delete(orgId);
    await writeAuditLog({ actorUserId: userId, eventType: "LLM_ENDPOINT_APPROVED", targetId: origin, description: `LLM endpoint ${origin} approved by its admin requester`, metadata: { orgId } });
    return "approved";
  }

  await prisma.llmEndpoint.create({ data: { orgId, origin, requestedByUserId: userId } });
  await writeAuditLog({ actorUserId: userId, eventType: "LLM_ENDPOINT_REQUESTED", targetId: origin, description: `LLM endpoint ${origin} requested for ${provider}`, metadata: { orgId } });
  log.info(`[llm-endpoints] ${origin} requested by ${userId} for ${provider} in org ${orgId}`);
  return "pending";
}

/** An org admin's decision on a request filed in their org; null when there is no such request there. */
export async function reviewLlmEndpoint(orgId: string, id: string, approve: boolean, reviewerId: string, note?: string): Promise<{ origin: string; status: LlmEndpointStatus } | null> {
  const row = await prisma.llmEndpoint.findUnique({ where: { id } });
  if (!row || row.orgId !== orgId) return null;
  const status: LlmEndpointStatus = approve ? "approved" : "rejected";
  await prisma.llmEndpoint.update({
    where: { id },
    data: { status, reviewedByUserId: reviewerId, reviewedAt: new Date(), reviewNote: note ?? null },
  });
  cache.delete(orgId);
  await writeAuditLog({
    actorUserId: reviewerId,
    eventType: approve ? "LLM_ENDPOINT_APPROVED" : "LLM_ENDPOINT_REJECTED",
    targetId: row.origin,
    description: `LLM endpoint ${row.origin} ${status}`,
    metadata: { orgId, ...(note ? { note } : {}) },
  });
  return { origin: row.origin, status };
}

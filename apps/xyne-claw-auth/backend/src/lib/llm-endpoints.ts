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

/** "disabled": custom endpoints are off for this deployment or org, so nothing can be requested. */
export type LlmEndpointStatus = "approved" | "pending" | "rejected" | "disabled";

/** scheme://host[:port], lowercase; undefined for something that is not a URL. */
export function endpointOrigin(url: string): string | undefined {
  try {
    return new URL(url).origin.toLowerCase();
  } catch {
    return undefined;
  }
}

/** Whether the deployment lets `provider` be used at all (CLAW_ALLOWED_LLM_PROVIDERS). */
export function isLlmProviderAllowed(provider: string): boolean {
  return CONFIG.allowedLlmProviders.length === 0 || CONFIG.allowedLlmProviders.includes(provider.toLowerCase());
}

/**
 * The providers' own endpoints and the platform's LiteLLM: usable in every org without a request,
 * for the providers the deployment allows.
 */
function builtinOrigins(): Set<string> {
  const urls: Array<[string, string]> = [
    ["claude", providerBaseUrl("claude", {})],
    ["codex", providerBaseUrl("codex", {})],
    ["codex", providerBaseUrl("codex", { authType: "oauth_token" })],
    ["copilot", providerBaseUrl("copilot", {})],
    ["copilot", "https://api.githubcopilot.com"],
    ["openrouter", providerBaseUrl("openrouter", {})],
    ["litellm", CONFIG.litellmBaseUrl],
  ];
  return new Set(
    urls
      .filter(([provider]) => isLlmProviderAllowed(provider))
      .map(([, url]) => endpointOrigin(url))
      .filter((o): o is string => !!o),
  );
}

const CACHE_MS = 30_000;
const cache = new Map<string, { at: number; customAllowed: boolean; approved: Set<string> }>();

/**
 * The org's approved custom origins, and whether custom endpoints are on for it: the deployment
 * must allow them (CLAW_CUSTOM_LLM_ENDPOINTS) and the org must not have turned them off.
 */
async function orgEndpoints(orgId: string): Promise<{ customAllowed: boolean; approved: Set<string> }> {
  const hit = cache.get(orgId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit;
  if (CONFIG.customLlmEndpoints !== "admin-approval") {
    const off = { at: Date.now(), customAllowed: false, approved: new Set<string>() };
    cache.set(orgId, off);
    return off;
  }
  const [org, rows] = await Promise.all([
    prisma.organization.findUnique({ where: { id: orgId }, select: { customLlmEndpoints: true } }),
    prisma.llmEndpoint.findMany({ where: { orgId, status: "approved" }, select: { origin: true } }),
  ]);
  const customAllowed = org?.customLlmEndpoints === true;
  const entry = { at: Date.now(), customAllowed, approved: customAllowed ? new Set(rows.map((r) => r.origin)) : new Set<string>() };
  cache.set(orgId, entry);
  return entry;
}

/** Whether an admin of this org may approve custom LLM endpoints right now (deployment and org). */
export async function customLlmEndpointsAllowed(orgId: string): Promise<boolean> {
  return (await orgEndpoints(orgId)).customAllowed;
}

/** Whether a URL's origin may receive a key and a run's prompts in this org. */
export async function isLlmEndpointApproved(orgId: string, url: string): Promise<boolean> {
  const origin = endpointOrigin(url);
  if (!origin) return false;
  if (builtinOrigins().has(origin)) return true;
  return (await orgEndpoints(orgId)).approved.has(origin);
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
 * origin and org). An org admin's own save approves it. A rejected origin stays rejected. With
 * custom endpoints off (deployment or org), only the built-in endpoints save: the rest are "disabled".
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
  if (!(await customLlmEndpointsAllowed(orgId))) return "disabled";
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
  if (approve && !(await customLlmEndpointsAllowed(orgId))) throw new LlmCustomEndpointsOffError();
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

export class LlmCustomEndpointsOffError extends Error {
  constructor() {
    super("Custom LLM endpoints are turned off for this org");
    this.name = "LlmCustomEndpointsOffError";
  }
}

/**
 * An org admin turns custom endpoints on or off for their org. Off takes effect at once (approved
 * rows stop being used); on only reaches the deployment's ceiling (CLAW_CUSTOM_LLM_ENDPOINTS).
 */
export async function setOrgCustomLlmEndpoints(orgId: string, on: boolean, userId: string): Promise<{ org: boolean; deployment: "off" | "admin-approval"; effective: boolean }> {
  await prisma.organization.update({ where: { id: orgId }, data: { customLlmEndpoints: on } });
  cache.delete(orgId);
  await writeAuditLog({
    actorUserId: userId,
    eventType: on ? "LLM_CUSTOM_ENDPOINTS_ON" : "LLM_CUSTOM_ENDPOINTS_OFF",
    targetId: orgId,
    description: `Custom LLM endpoints turned ${on ? "on" : "off"} for the org`,
    metadata: { orgId, deployment: CONFIG.customLlmEndpoints },
  });
  return { org: on, deployment: CONFIG.customLlmEndpoints, effective: await customLlmEndpointsAllowed(orgId) };
}

/** The org's LLM endpoint policy as its admins see it. */
export async function orgLlmEndpointPolicy(orgId: string): Promise<{ org: boolean; deployment: "off" | "admin-approval"; providers: string[]; effective: boolean }> {
  const org = await prisma.organization.findUnique({ where: { id: orgId }, select: { customLlmEndpoints: true } });
  return {
    org: org?.customLlmEndpoints ?? false,
    deployment: CONFIG.customLlmEndpoints,
    providers: CONFIG.allowedLlmProviders,
    effective: await customLlmEndpointsAllowed(orgId),
  };
}

/**
 * What a member's credential form needs: whether a custom base URL can be saved, and if not,
 * whether the deployment or the org turned it off.
 */
export async function memberLlmEndpointPolicy(orgId: string): Promise<{ customEndpoints: boolean; offBy: "deployment" | "org" | null; providers: string[] }> {
  const customEndpoints = await customLlmEndpointsAllowed(orgId);
  const offBy = customEndpoints ? null : CONFIG.customLlmEndpoints === "off" ? "deployment" : "org";
  return { customEndpoints, offBy, providers: CONFIG.allowedLlmProviders };
}

import { Router, type Request, type Response } from "express";
import { userCredentialScope, type CredentialFields } from "../lib/provider-credential-scope.js";
import { DataPlaneError } from "../lib/data-plane.js";
import { copyToShared, credentialIntake, dataPlaneStatus, finishConnect, IntakeQuery, SaveCredentialBody, saveBodyError, saveTypedKey, startConnect } from "../lib/model-credential-flows.js";
import { z } from "zod";
import crypto from "node:crypto";
import { asyncHandler, ok, badRequest, forbidden, notFound, HttpError, publicError } from "../lib/http.js";
import {
  userProviderCredentialsRepository,
  sharedProviderCredentialRepository,
  agentProviderCredentialsRepository,
} from "../repositories/index.js";
import { getRequesterId, isAgentAdmin, requireRequester } from "../middleware/agent-acl.js";
import { prisma } from "../db.js";
import { writeAuditLog } from "../lib/audit.js";
import { encrypt, decrypt } from "../crypto.js";
import { CONFIG, CLAUDE_OAUTH, claudeOAuthConfigured } from "../config.js";
import { oauthLimiter } from "../middleware/rate-limiters.js";
import { redisService } from "../redis.js";
import { fetchAnthropicModels } from "./agents.js";
import {
  listStoredModels,
  modelServedBy,
  providerNeedsKey,
  storedModelList,
  verifyStoredCredential,
} from "../lib/provider-credential-verify.js";
import { assertSafeOutboundUrl } from "../lib/safe-fetch.js";
import { assertLlmEndpointUsable, LlmEndpointNotApprovedError, llmEndpointStatus, memberLlmEndpointPolicy, type LlmEndpointStatus } from "../lib/llm-endpoints.js";
import { guard } from "../acl/guard.js";
import { requireAdminPasskey } from "../lib/admin-passkey.js";
import { sharesWithOthers, shareTarget } from "../lib/shared-key-share.js";
import { isSelf, principalOf } from "../acl/principal.js";
import * as org from "../acl/policies/org.js";
import { createLogger } from "../logger.js";

const log = createLogger("settings");

const router = Router();

const VALID_PROVIDERS = new Set(["spaces", "copilot", "claude", "codex", "openrouter", "litellm"]);


/** The org a user's own provider credentials belong to (they are sealed under it). */
async function userOrgId(userId: string): Promise<string> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { orgId: true } });
  if (!user?.orgId) throw badRequest("No org context");
  return user.orgId;
}

// GET /settings/llm-endpoint-policy — whether the user's org allows custom LLM base URLs (lib/llm-endpoints.ts)
router.get("/llm-endpoint-policy", guard({ who: ["user"], check: org.member }), asyncHandler(async (req: Request, res: Response) => {
  const userId = requireRequester(req);
  ok(res, await memberLlmEndpointPolicy(await userOrgId(userId)));
}));

// GET /settings/provider-credentials — list user's credentials (without raw keys)
router.get("/provider-credentials", guard({ who: ["user"], check: org.member }), asyncHandler(async (req: Request, res: Response) => {
  const userId = requireRequester(req);
  const rows = await userProviderCredentialsRepository.listByUser(userId);
  const data = rows.map((r) => ({
    provider: r.provider,
    model: r.model,
    baseUrl: r.baseUrl,
    authType: r.authType,
    reasoningEffort: r.reasoningEffort,
    hasApiKey: Boolean(r.encryptedKey),
    sharedCredentialName: r.sharedCredentialName,
  }));
  ok(res, data);
}));

// PUT /settings/provider-credentials/:provider — upsert credentials for a provider
const SaveParams = z.object({ provider: z.string().refine((p) => VALID_PROVIDERS.has(p)) });

router.put("/provider-credentials/:provider", guard({ who: ["user"], check: org.member }), asyncHandler(async (req: Request<{ provider: string }>, res: Response) => {
  const userId = requireRequester(req);
  const params = SaveParams.safeParse(req.params);
  if (!params.success) throw badRequest(`provider must be one of ${[...VALID_PROVIDERS].join(", ")}`);
  const body = SaveCredentialBody.safeParse(req.body ?? {});
  if (!body.success) throw badRequest(saveBodyError(body.error));
  const { provider } = params.data;
  const { key, model, baseUrl, authType, reasoningEffort } = body.data;

  const data: CredentialFields = {};
  if (model !== undefined) data.model = model || null;
  if (baseUrl !== undefined) data.baseUrl = baseUrl || null;
  if (authType !== undefined) data.authType = authType;
  if (reasoningEffort !== undefined) data.reasoningEffort = reasoningEffort || null;

  if (baseUrl) {
    try {
      await assertSafeOutboundUrl(baseUrl, { allowLoopbackInDev: true });
    } catch {
      throw badRequest("baseUrl must be a public https endpoint");
    }
  }

  // A custom endpoint needs an admin of the user's org to approve it: saving files the request,
  // and the key is not sent there (no verification) until it is approved (lib/llm-endpoints.ts).
  const orgId = await userOrgId(userId);
  let endpointStatus: LlmEndpointStatus = "approved";
  if (baseUrl) {
    const prior = await userProviderCredentialsRepository.findByUserAndProvider(userId, provider);
    endpointStatus = await llmEndpointStatus(orgId, provider, baseUrl, authType ?? prior?.authType);
    if (endpointStatus === "rejected") throw badRequest("An org admin rejected this LLM endpoint");
    if (endpointStatus === "disabled") throw badRequest("Custom LLM endpoints are turned off for this org");
  }

  const existing = await userProviderCredentialsRepository.findByUserAndProvider(userId, provider);
  // The endpoint and auth type are sealed with the key: changing either needs the key again.
  const moved = (data.baseUrl !== undefined && data.baseUrl !== (existing?.baseUrl ?? null)) || (data.authType !== undefined && data.authType !== (existing?.authType ?? null));
  if (!key && existing?.encryptedKey && moved) throw badRequest("Changing the endpoint or auth type needs the key again");
  let row;
  if (key) {
    // A new key goes to exactly the endpoint this request names (the box must name the same one,
    // the data plane checks): none means the provider's own, so the row says so too.
    data.baseUrl = data.baseUrl ?? null;
    let saved: Awaited<ReturnType<typeof userProviderCredentialsRepository.upsert>> | undefined;
    const verification = await saveTypedKey({
      actor: { orgId, userId },
      credential: userCredentialScope(orgId, userId, provider),
      provider,
      authType: data.authType ?? existing?.authType ?? null,
      baseUrl: data.baseUrl,
      box: key,
      model: model ?? existing?.model ?? null,
      // A key for an endpoint still waiting for approval is saved but not sent anywhere yet.
      check: providerNeedsKey(provider) && endpointStatus === "approved",
      write: async (sealed) => {
        saved = await userProviderCredentialsRepository.upsert(userId, provider, data, sealed);
      },
    });
    if (!verification.ok) throw new HttpError(verification.kind === "rejected" ? 400 : 502, verification.message);
    row = saved!;
  } else {
    row = await userProviderCredentialsRepository.upsert(userId, provider, data);
  }
  ok(res, {
    provider: row.provider,
    model: row.model,
    baseUrl: row.baseUrl,
    authType: row.authType,
    reasoningEffort: row.reasoningEffort,
    hasApiKey: Boolean(row.encryptedKey),
    baseUrlStatus: endpointStatus,
    ...(endpointStatus === "pending" ? { message: "Saved. This endpoint is used once an admin of your org approves it." } : {}),
  });
}));

// GET /settings/provider-credentials/:provider/intake?authType= — what the browser encrypts a typed key
// to (the data plane's intake key) and for (owner, path, kind), and signs. The key never comes here.
const IntakeParams = z.object({
  provider: z.string().refine((p) => VALID_PROVIDERS.has(p) && providerNeedsKey(p), "This provider takes no key"),
});

router.get("/provider-credentials/:provider/intake", guard({ who: ["user"], check: org.member }), asyncHandler(async (req: Request<{ provider: string }>, res: Response) => {
  const userId = requireRequester(req);
  const params = IntakeParams.safeParse(req.params);
  if (!params.success) throw badRequest("This provider takes no key");
  const query = IntakeQuery.safeParse(req.query);
  if (!query.success) throw badRequest("authType must be 'api_key' or 'oauth_token'");
  const { provider } = params.data;
  const orgId = await userOrgId(userId);
  try {
    ok(res, await credentialIntake(userCredentialScope(orgId, userId, provider), provider, query.data.authType ?? null));
  } catch (err) {
    throw new HttpError(dataPlaneStatus(err), "Keys can't be saved right now");
  }
}));

// POST /settings/provider-credentials/:provider/verify
router.post("/provider-credentials/:provider/verify", guard({ who: ["user"], check: org.member }), asyncHandler(async (req: Request<{ provider: string }>, res: Response) => {
  const userId = requireRequester(req);
  const { provider } = req.params;
  if (!VALID_PROVIDERS.has(provider)) {
    throw badRequest(`provider must be one of ${[...VALID_PROVIDERS].join(", ")}`);
  }
  if (!providerNeedsKey(provider)) {
    ok(res, { provider, status: "ok", models: 0 });
    return;
  }

  const cred = await userProviderCredentialsRepository.findByUserAndProvider(userId, provider);
  if (!cred?.encryptedKey) {
    ok(res, { provider, status: "missing", message: "No key saved for this provider." });
    return;
  }

  const verification = await verifyStoredCredential({ actor: { orgId: cred.vaultScope.org, userId }, credential: cred.vaultScope, provider, baseUrl: cred.baseUrl, authType: cred.authType });
  if (verification.ok) {
    ok(res, {
      provider,
      status: modelServedBy(verification.models, cred.model) ? "ok" : "model-unavailable",
      models: verification.models.length,
      ...(modelServedBy(verification.models, cred.model)
        ? {}
        : { message: `This key cannot serve "${cred.model}".` }),
    });
    return;
  }
  ok(res, {
    provider,
    status: verification.kind === "rejected" ? "invalid" : "unknown",
    message: verification.message,
  });
}));

// DELETE /settings/provider-credentials/:provider
router.delete("/provider-credentials/:provider", guard({ who: ["user"], check: org.member }), asyncHandler(async (req: Request<{ provider: string }>, res: Response) => {
  const userId = requireRequester(req);
  await userProviderCredentialsRepository.delete(userId, req.params.provider);
  ok(res);
}));

// POST /settings/provider-credentials/:provider/share — "connect once, share
// to agents": promote the requester's PERSONAL credential into an org-level
// SharedProviderCredential and bind the given agents to it. The personal row
// becomes a binding too (NOT a sibling copy — two live copies of one OAuth
// account invalidate each other's sessions; see SharedProviderCredential).
// Re-calling with more agentIds reuses the existing shared credential.
// Agents must belong to the requester (or requester is an agent admin of the agent's org).
router.post("/provider-credentials/:provider/share", guard({ who: ["user"], check: org.member }), asyncHandler(async (req: Request<{ provider: string }>, res: Response) => {
  const userId = requireRequester(req);
  const provider = req.params.provider;
  if (!VALID_PROVIDERS.has(provider) || provider === "spaces") {
    throw badRequest("Provider cannot be shared");
  }
  const { name, agentIds, platform, sharedId: pendingSharedId, approval } = req.body as { name?: string; agentIds?: string[]; platform?: boolean; sharedId?: string; approval?: unknown };
  const targetAgentIds = Array.isArray(agentIds) ? agentIds.filter((a): a is string => typeof a === "string" && !!a.trim()) : [];
  if (targetAgentIds.length === 0) {
    throw badRequest("agentIds (non-empty array) is required");
  }

  const user = await prisma.user.findUnique({ where: { id: userId }, select: { orgId: true } });
  if (!user?.orgId) throw badRequest("No org context");
  if (platform) throw badRequest("A shared credential belongs to one org");
  const admin = await isAgentAdmin(userId, user.orgId);

  // RAW row (not materialized): sharing a binding just reuses its shared cred.
  const raw = await prisma.userProviderCredentials.findUnique({
    where: { userId_provider: { userId, provider } },
  });
  if (!raw) {
    throw notFound(`Connect ${provider} in your settings first`);
  }

  let sharedId = raw.sharedCredentialId;
  if (!sharedId) {
    if (!raw.encryptedKey) {
      throw badRequest(`Your ${provider} credential has no key material — reconnect it first`);
    }
    // The data plane copies the user's key to a new shared row on their passkey's approval;
    // claw-auth never opens it. First call: the row is made and the browser gets what to
    // approve; the second (with sharedId and the approval) copies.
    const settings = { model: raw.model, baseUrl: raw.baseUrl, authType: raw.authType, reasoningEffort: raw.reasoningEffort };
    const copied = await copyToShared({
      actor: { orgId: user.orgId, userId },
      from: userCredentialScope(user.orgId, userId, provider),
      sharedId: pendingSharedId,
      approval,
      settings,
      create: () => sharedProviderCredentialRepository.create({
        orgId: user.orgId,
        provider,
        name: name?.trim() || `${provider} (shared)`,
        ...settings,
        ownerUserId: userId,
      }),
    });
    if (copied.status === "approve") {
      ok(res, { needsApproval: true, sharedId: copied.sharedId, share: copied.share });
      return;
    }
    const shared = { id: copied.sharedId };
    sharedId = shared.id;
    // Convert the personal row into a binding, keeping the user's model/
    // effort choices as personal overrides.
    await userProviderCredentialsRepository.bindShared(userId, provider, sharedId, {
      model: raw.model,
      reasoningEffort: raw.reasoningEffort,
    });
    await writeAuditLog({
      actorUserId: userId,
      eventType: "PROVIDER_CREDENTIAL_PROMOTED",
      targetId: sharedId,
      description: `Promoted personal ${provider} credential to shared "${name?.trim() || `${provider} (shared)`}"`,
    });
  }

  // The copy above was approved for the key alone. An agent admin adding other people's agents
  // confirms which; the page then sends this again, with the key shared.
  const others = admin && (await sharesWithOthers(principalOf(req), user.orgId, targetAgentIds));
  if (others) await requireAdminPasskey(req, "shared-key-share", shareTarget(`own ${provider}`, targetAgentIds), "agent-admin");

  // Scope check depends on the SHARED credential (may be a reused one),
  // not the requester's org.
  const sharedRow = await sharedProviderCredentialRepository.findById(sharedId);
  const sharedOrgId = sharedRow?.orgId ?? null;

  const results: Array<{ agentId: string; ok: boolean; error?: string }> = [];
  for (const agentId of targetAgentIds) {
    const agent = await prisma.agent.findUnique({
      where: { id: agentId },
      select: { id: true, slug: true, orgId: true, ownerUserId: true },
    });
    // A shared credential binds only within its org.
    if (!agent || agent.orgId !== sharedOrgId) {
      results.push({ agentId, ok: false, error: "Agent not found in the credential's org" });
      continue;
    }
    // Any of the requester's ids (canonical, Spaces) may be the agent's owner.
    if (!isSelf(principalOf(req), agent.ownerUserId) && !(admin && agent.orgId === user.orgId)) {
      results.push({ agentId, ok: false, error: "You don't own this agent" });
      continue;
    }
    await agentProviderCredentialsRepository.bindShared(agent.id, provider, sharedId);
    await writeAuditLog({
      actorUserId: userId,
      eventType: "PROVIDER_CREDENTIAL_BOUND",
      targetId: sharedId,
      description: `Bound agent ${agent.slug} to shared ${provider} credential`,
    });
    results.push({ agentId, ok: true });
  }

  ok(res, { sharedCredentialId: sharedId, results });
}));

// ── Account connections (GitHub Copilot device flow; Codex, Claude OAuth with PKCE) ──
// Run by the data plane: it keeps the verifier or device code and the tokens, and seals the
// session for this user. claw-auth relays the pasted code (or a poll) with the person's device
// signature over the flow (op "credential") and stores the ciphertext.
const USER_CONNECTS: Record<string, { start: string; finish: string; fields: { model?: string; authType: string; baseUrl: string } }> = {
  copilot: { start: "/copilot/github-login", finish: "/copilot/github-poll", fields: { model: "gpt-4o", authType: "oauth_token", baseUrl: "https://api.githubcopilot.com" } },
  codex: { start: "/codex/oauth/start", finish: "/codex/oauth/exchange", fields: { authType: "oauth_token", baseUrl: "https://api.openai.com/v1" } },
  claude: { start: "/provider-credentials/claude/oauth/start", finish: "/provider-credentials/claude/oauth/exchange", fields: { authType: "oauth_token", baseUrl: "https://api.anthropic.com" } },
};

/** A pasted code: a bare code, `code#state`, or the full redirect URL (which also names the flow). */
function pastedCode(raw: string | undefined): { code?: string; flow?: string } {
  const text = (raw ?? "").trim();
  if (text.startsWith("http") || text.includes("code=")) {
    try {
      const u = text.startsWith("http") ? new URL(text) : new URL(`http://x?${text}`);
      return { ...(u.searchParams.get("code") ? { code: u.searchParams.get("code")! } : {}), ...(u.searchParams.get("state") ? { flow: u.searchParams.get("state")! } : {}) };
    } catch { /* a bare code */ }
  }
  const [code, flow] = text.split("#", 2);
  return { ...(code ? { code } : {}), ...(flow ? { flow } : {}) };
}

for (const [provider, connect] of Object.entries(USER_CONNECTS)) {
  router.post(connect.start, guard({ who: ["user"], check: org.member }), oauthLimiter, asyncHandler(async (req: Request, res: Response) => {
    const userId = requireRequester(req);
    const orgId = await userOrgId(userId);
    const flow = await startConnect({ orgId, userId }, userCredentialScope(orgId, userId, provider), provider);
    // `state` is the flow id too, for callers that read the old field.
    ok(res, { ...flow, state: flow["flow"] });
  }));

  router.post(connect.finish, guard({ who: ["user"], check: org.member }), oauthLimiter, asyncHandler(async (req: Request, res: Response) => {
    const userId = requireRequester(req);
    const orgId = await userOrgId(userId);
    const body = (req.body ?? {}) as { code?: string; state?: string; flow?: string; deviceSignature?: string };
    const pasted = pastedCode(body.code);
    const flow = body.flow ?? body.state ?? pasted.flow;
    if (!flow || !body.deviceSignature || (provider !== "copilot" && !pasted.code)) throw badRequest("flow, deviceSignature and (for a sign-in) code are required");
    let status: Awaited<ReturnType<typeof finishConnect>>;
    try {
      status = await finishConnect({ orgId, userId }, userCredentialScope(orgId, userId, provider), provider, { flow, ...(pasted.code ? { code: pasted.code } : {}), deviceSignature: body.deviceSignature }, (sealed) =>
        userProviderCredentialsRepository.upsert(userId, provider, connect.fields, sealed),
      );
    } catch (err) {
      throw new HttpError(dataPlaneStatus(err), err instanceof DataPlaneError ? err.reason ?? `${provider} login failed` : `${provider} login failed`);
    }
    ok(res, { status, connected: status === "approved" });
  }));
}

// ── Model catalog fetchers (live, keyed on user's stored credentials) ─

interface CopilotModel { id: string; name: string }

router.get("/copilot/models", guard({ who: ["user"], check: org.member }), asyncHandler(async (req: Request, res: Response) => {
  const userId = requireRequester(req);
  const cred = await userProviderCredentialsRepository.findByUserAndProvider(userId, "copilot");
  if (!cred?.encryptedKey) {
    throw badRequest("Copilot is not configured. Log in with GitHub first.");
  }
  // Listed by the data plane with the stored GitHub token (the kind's `models` call); never opened here.
  const reply = await storedModelList({ actor: { orgId: cred.vaultScope.org, userId }, credential: cred.vaultScope, provider: "copilot", baseUrl: cred.baseUrl, authType: cred.authType });
  if (!reply.ok) throw new HttpError(502, `GitHub Copilot returned ${reply.status}`);
  const body = reply.body as {
    data?: Array<{ id?: string; name?: string; model_picker_enabled?: boolean; capabilities?: { type?: string } }>;
  };
  const models: CopilotModel[] = (body.data ?? [])
    .filter((m) => m.id && m.capabilities?.type === "chat" && m.model_picker_enabled !== false)
    .map((m) => ({ id: m.id as string, name: m.name ?? m.id as string }));
  ok(res, models);
}));

router.get("/claude/models", guard({ who: ["user"], check: org.member }), asyncHandler(async (req: Request, res: Response) => {
  const userId = requireRequester(req);
  const cred = await userProviderCredentialsRepository.findByUserAndProvider(userId, "claude");
  if (!cred?.encryptedKey) {
    throw badRequest("Claude is not configured. Save an API key first.");
  }
  try {
    const models = await fetchAnthropicModels({ orgId: cred.vaultScope.org, userId }, cred);
    ok(res, models);
  } catch (err) {
    log.error("[settings] listing Claude models failed:", err);
    throw badRequest(publicError(err, "Failed to fetch Claude models"));
  }
}));

// ChatGPT OAuth tokens lack the Platform's `api.model.read` scope, so OpenAI's
// own /v1/models endpoint 403s. The Codex CLI works around this by hitting the
// ChatGPT backend's /models endpoint instead (https://chatgpt.com/backend-api/models),
// which IS authorized for ChatGPT tokens and returns the same authoritative list the
// CLI shows in its picker. Source: openai/codex codex-rs/backend-client/src/client.rs +
// codex-rs/login/src/auth/agent_identity.rs (DEFAULT_CHATGPT_BACKEND_BASE_URL).
const CODEX_CHATGPT_BACKEND = "https://chatgpt.com/backend-api";

interface CodexBackendModel {
  slug: string;
  display_name?: string;
  description?: string;
  default_reasoning_level?: string;
  supported_reasoning_levels?: Array<{ effort: string; description?: string }>;
  visibility?: string;
  supported_in_api?: boolean;
  priority?: number;
}

router.get("/codex/models", guard({ who: ["user"], check: org.member }), asyncHandler(async (req: Request, res: Response) => {
  const userId = requireRequester(req);
  const cred = await userProviderCredentialsRepository.findByUserAndProvider(userId, "codex");
  if (!cred?.encryptedKey) {
    throw badRequest("OpenAI is not configured. Save an API key first.");
  }

  // Listed by the data plane with the stored key (the kind's `models` call: the ChatGPT backend's
  // /codex/models for a sign-in, /models for an API key); never opened here.
  const isOauth = cred.authType === "oauth_token";
  const reply = await storedModelList({ actor: { orgId: cred.vaultScope.org, userId }, credential: cred.vaultScope, provider: "codex", baseUrl: cred.baseUrl, authType: cred.authType });
  if (!reply.ok) throw new HttpError(502, `OpenAI returned ${reply.status}`);

  if (isOauth) {
    // ChatGPT backend wraps the list under `models` (ModelsResponse in codex-rs).
    // Exclude hidden entries (visibility: "hide"/"none") and sort by picker priority.
    const body = reply.body as { models?: CodexBackendModel[] };
    const data = body.models ?? [];
    const models = data
      .filter((m) => m.slug)
      .filter((m) => m.visibility !== "hide" && m.visibility !== "none")
      .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0))
      .map((m) => ({ id: m.slug, name: m.display_name ?? m.slug }));
    ok(res, models);
    return;
  }

  // Platform /v1/models returns { data: [{ id }] } — filter to chat-capable families.
  const body = reply.body as { data?: Array<{ id?: string }> };
  const models = (body.data ?? [])
    .filter((m): m is { id: string } => Boolean(m.id))
    .filter((m) => /^(gpt-|o\d|chatgpt-)/i.test(m.id))
    .map((m) => ({ id: m.id, name: m.id }));
  ok(res, models);
}));


// POST /settings/provider-credentials/litellm/models — the models the user's saved LiteLLM/Grid
// key may call (LiteLLM's /v1/models is scoped to the key), listed by the data plane. A key the user
// just typed is saved first (encrypted in the browser); it is never sent here in plain text.
router.post("/provider-credentials/litellm/models", guard({ who: ["user"], check: org.member }), asyncHandler(async (req: Request, res: Response) => {
  const userId = requireRequester(req);
  if ((req.body as { apiKey?: string } | undefined)?.apiKey) throw badRequest("Save the key first; it is never sent to the server in plain text.");
  const cred = await userProviderCredentialsRepository.findByUserAndProvider(userId, "litellm");
  if (!cred?.encryptedKey) throw badRequest("LiteLLM is not configured. Save an API key first.");
  try {
    await assertLlmEndpointUsable(await userOrgId(userId), "litellm", cred.baseUrl ?? null);
  } catch (err) {
    if (err instanceof LlmEndpointNotApprovedError) throw badRequest(err.message);
    throw err;
  }
  try {
    const models = (await listStoredModels({ orgId: cred.vaultScope.org, userId }, "litellm", cred)).sort((a, b) => a.name.localeCompare(b.name));
    ok(res, models);
  } catch (err) {
    log.error("[settings] listing LiteLLM models failed:", err);
    throw new HttpError(502, publicError(err, "Failed to fetch LiteLLM models"));
  }
}));

export const settingsRouter = router;

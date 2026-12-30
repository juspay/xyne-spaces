/**
 * Apply side of the agent-authoring tools (xyne-claw-shared/src/tools/agent-tools).
 *
 * Every one of those tools is a WRITE tool: the pod signs a pending action and
 * executes nothing, and this module runs only after a human clicked Approve in
 * flow-action. By the time we are called the HMAC over {serverType, tool,
 * params, userId} has been verified and `userId` is the approver, so `params`
 * are trusted as *transport* — but NOT as authority. Two rules follow:
 *
 *   1. Permission is re-checked HERE, against the row, at apply time. The pod
 *      cannot enforce an ACL it cannot read, and the draft may have been signed
 *      minutes ago by an agent acting for a user whose rights have since
 *      changed. Creates are owned by the approver; updates require edit rights
 *      on the target.
 *
 *   2. Nothing an agent supplies becomes a credential. create-mcp runs the
 *      shared `validateMcpProposal` policy (https-only, no stdio fields, no
 *      secret-shaped values) a second time on this side, because the pod-side
 *      check is advice and this one is enforcement.
 *
 * Kept out of flow-action.ts deliberately: that file is already the single
 * biggest branch point in the service, and six more tool cases inline would
 * bury the MCP path that the rest of it is about.
 */

import { promptOnCard } from "xyne-claw-shared";
import { prisma } from "../db.js";
import { errMsg } from "./errors.js";
import type { Prisma } from "@prisma/client";
import { editAgentConfig } from "./agent-config.js";
import { withRevision } from "./agent-config-validation.js";
import {
  agentRepository,
  agentShareRepository,
  subagentDefinitionRepository,
  subagentShareRepository,
} from "../repositories/index.js";
import { isAgentAdmin } from "../middleware/agent-acl.js";
import { resolveAgentCapabilities, toConfigTools, unknownToolsNote } from "./agent-card.js";
import { writeAuditLog } from "./audit.js";
import { clearConnectorTools, isBuiltInConnector } from "./connector-visibility.js";
import { DataPlaneError, deleteTexts, isPersonsText, storeText, type PutTextResult, type ToolApproval } from "./data-plane.js";
import { createLogger } from "../logger.js";

const log = createLogger("agent-tools-apply");

/** Tool slugs this module owns. flow-action routes on this set. */
export const AGENT_TOOL_SLUGS = new Set([
  "create-agent",
  "clone-agent",
  "update-agent",
  "create-subagent",
  "update-subagent",
  "create-mcp",
]);

export type ApplyResult =
  | { ok: true; message: string; note?: string }
  // `reason`: the approver's browser has to sign (again); nothing was applied.
  | { ok: false; error: string; reason?: string };

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const strList = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim() !== "").map((x) => x.trim()) : [];

/** Lowercase-kebab, matching the slug rules the agent + subagent routes enforce. */
function kebab(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

function isValidKebab(slug: string): boolean {
  return /^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug);
}

/** The approver's org — every row written here is scoped to it. */
async function orgOf(userId: string): Promise<string | null> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { orgId: true } });
  return user?.orgId ?? null;
}

/**
 * Resolve a flat tool-identifier list into the agent config's tool buckets,
 * reusing the same resolver the draft card uses so a name means the same thing
 * on both paths. Unknown names are reported, never fatal — an agent that
 * hallucinated one tool out of eight should still produce the other seven.
 */
async function resolveTools(toolIds: string[], orgId: string, userId: string) {
  const { buildAvailableToolsCatalog } = await import("../routes/tools.js");
  const catalog = await buildAvailableToolsCatalog(orgId);
  return resolveAgentCapabilities(toolIds, catalog, userId);
}

// ── Agents ───────────────────────────────────────────────────────────────────

/**
 * The prompt an approved card replaces: a full replacement is put as approved text. Anchored
 * edits apply at the data plane on the approver's device signature (op text-edit), which a card
 * click doesn't carry, so they are approved in Claw on the web. So is a prompt too long for the card.
 */
function approvedPrompt(params: Record<string, unknown>): { text?: string } | { error: string } {
  if (params["promptEdits"] !== undefined) return { error: "Prompt edits are approved in Claw on the web: open the agent there to review and approve them." };
  const text = str(params["systemPrompt"]);
  if (text && promptOnCard(text) === undefined) return { error: "This prompt is too long to approve on a card. Change it in Claw on the web." };
  return text ? { text } : {};
}

/** Stores the prompt of a row just made and `use`s it; the row is removed when either fails, so the approval can be tried again. */
async function withStoredPrompt(put: () => Promise<PutTextResult>, use: (put: PutTextResult) => Promise<unknown>, actor: { orgId: string; userId: string }, remove: () => Promise<unknown>): Promise<void> {
  let stored: PutTextResult | undefined;
  try {
    stored = await put();
    await use(stored);
  } catch (err) {
    await remove().catch((e: unknown) => log.warn(`a row without its prompt stayed: ${errMsg(e)}`));
    if (stored) await deleteTexts(actor, [stored.id]).catch(() => {});
    throw err;
  }
}

async function createAgent(params: Record<string, unknown>, userId: string): Promise<ApplyResult> {
  const name = str(params["name"]);
  const description = str(params["description"]);
  const systemPrompt = str(params["systemPrompt"]);
  const slug = kebab(str(params["slug"]) || name);

  if (!name || !description || !systemPrompt) {
    return { ok: false, error: "Agent name, description and system prompt are all required." };
  }
  if (!slug || !isValidKebab(slug)) {
    return { ok: false, error: `Invalid agent identifier "${slug}" — use lowercase letters, digits and single hyphens.` };
  }

  const orgId = await orgOf(userId);
  if (!orgId) return { ok: false, error: "Could not resolve your organization to create the agent." };

  if (await agentRepository.findBySlug(slug, orgId)) {
    return { ok: false, error: `An agent with the identifier "${slug}" already exists — nothing was created.` };
  }

  const resolved = await resolveTools(strList(params["tools"]), orgId, userId);
  const created = await agentRepository.create({
    slug,
    name,
    description,
    // The approved prompt is put at the data plane below; the column holds its marker.
    systemPrompt: "",
    scope: "personal",
    color: str(params["color"]) || "#6366f1",
    modelId: str(params["modelId"]),
    config: withRevision({ tools: toConfigTools(resolved) }),
    owner: { connect: { id: userId } },
    org: { connect: { id: orgId } },
  });
  await withStoredPrompt(
    () => storeText({ orgId, userId }, "agent-prompt", { orgId, agentId: created.id }, { plain: systemPrompt, reason: "agent-tool-approved" }),
    (put) => agentRepository.createAndActivatePromptVersion({ agentId: created.id, put, createdByUserId: userId }),
    { orgId, userId },
    () => agentRepository.delete(slug, orgId),
  );

  await writeAuditLog({
    actorUserId: userId,
    eventType: "AGENT_CREATED",
    targetId: created.id,
    description: `agent-authored agent "${name}" (${slug}) approved from a create-agent card`,
    metadata: { subagents: resolved.subagents, custom: resolved.custom },
  }).catch(() => {});
  log.info(`[create-agent] created ${slug} (id=${created.id}) owner=${userId} org=${orgId}`);

  const note = unknownToolsNote(resolved.unknown);
  return { ok: true, message: `Agent "${name}" created (\`${slug}\`).`, ...(note ? { note } : {}) };
}

async function cloneAgent(params: Record<string, unknown>, userId: string): Promise<ApplyResult> {
  const sourceSlug = kebab(str(params["sourceSlug"]));
  const name = str(params["name"]);
  const slug = kebab(str(params["slug"]) || name);

  if (!sourceSlug || !name) {
    return { ok: false, error: "Source agent identifier and clone name are required." };
  }
  if (!slug || !isValidKebab(slug)) {
    return { ok: false, error: `Invalid clone identifier "${slug}" — use lowercase letters, digits and single hyphens.` };
  }

  const orgId = await orgOf(userId);
  if (!orgId) return { ok: false, error: "Could not resolve your organization to clone the agent." };

  // Visibility is authorization here: knowing a private agent's slug must not
  // let an approval card copy its prompt, capabilities or KB grants.
  const source = await agentRepository.findBySlugVisibleTo(sourceSlug, orgId, userId);
  if (!source) return { ok: false, error: `No visible agent "${sourceSlug}" in your workspace.` };
  // Cloning someone else's agent needs its owner's or an agent admin's approval: only they clone here.
  if (source.ownerUserId !== userId && !(await isAgentAdmin(userId, source.orgId))) {
    return { ok: false, error: `Only the owner of "${source.name}" or an agent admin can clone it directly. Ask for a clone from the agent's page; the owner or an admin approves it.` };
  }

  // A deterministic destination slug makes approval replays safe: the first
  // approval creates the row and any duplicate click stops at this guard.
  if (await agentRepository.findBySlug(slug, orgId)) {
    return { ok: false, error: `An agent with the identifier "${slug}" already exists — nothing was cloned.` };
  }

  const clone = await agentRepository.cloneAgentForUser(source.id, userId, { name, slug });
  if (!clone) return { ok: false, error: `The source agent "${sourceSlug}" no longer exists.` };

  await writeAuditLog({
    actorUserId: userId,
    eventType: "AGENT_CREATED",
    targetId: clone.id,
    description: `agent-authored clone of "${source.name}" (${source.slug}) → "${clone.name}" (${clone.slug})`,
    metadata: { sourceAgentId: source.id, sourceSlug: source.slug },
  }).catch(() => {});
  log.info(`[clone-agent] cloned ${source.slug} → ${clone.slug} (id=${clone.id}) owner=${userId} org=${orgId}`);

  return {
    ok: true,
    message: `Agent "${source.name}" cloned as "${clone.name}" (\`${clone.slug}\`).`,
    note: "Only the prompt and skills were copied: set up its tools and connect your own integrations.",
  };
}

async function updateAgent(params: Record<string, unknown>, userId: string, approval: ToolApproval | undefined): Promise<ApplyResult> {
  const slug = kebab(str(params["slug"]));
  if (!slug) return { ok: false, error: "The agent's identifier is required." };

  const orgId = await orgOf(userId);
  if (!orgId) return { ok: false, error: "Could not resolve your organization." };

  const agent = await agentRepository.findBySlug(slug, orgId);
  if (!agent) return { ok: false, error: `No agent "${slug}" in your workspace.` };

  // Edit rights re-checked against the row, not the card.
  const share = await agentShareRepository.findByAgentAndUser(agent.id, userId);
  const mayEdit = agent.ownerUserId === userId || share?.role === "EDITOR" || (await isAgentAdmin(userId, agent.orgId));
  if (!mayEdit) {
    return { ok: false, error: `You don't have permission to change the agent "${slug}".` };
  }

  const data: Prisma.AgentUpdateManyMutationInput = {};
  const changed: string[] = [];
  for (const field of ["name", "description", "modelId", "color"] as const) {
    const value = str(params[field]);
    if (value) {
      data[field] = value;
      changed.push(field);
    }
  }

  // A full replacement is put at the data plane; anchored edits need the approver's device (approvedPrompt).
  const prompt = approvedPrompt(params);
  if ("error" in prompt) return { ok: false, error: prompt.error };
  if (prompt.text !== undefined) {
    const put = await storeText({ orgId, userId }, "agent-prompt", { orgId, agentId: agent.id }, { plain: prompt.text, reason: "agent-tool-approved", approval });
    if (put.changed) await agentRepository.createAndActivatePromptVersion({ agentId: agent.id, put, createdByUserId: userId });
    changed.push("systemPrompt");
  }

  let note: string | undefined;
  let tools: ReturnType<typeof toConfigTools> | undefined;
  if (params["tools"] !== undefined) {
    const resolved = await resolveTools(strList(params["tools"]), orgId, userId);
    tools = toConfigTools(resolved);
    changed.push("tools");
    note = unknownToolsNote(resolved.unknown);
  }

  if (changed.length === 0) {
    return { ok: false, error: "Nothing to change — no fields were supplied." };
  }

  // The other settings stay (automationProvider, sandbox flags, …).
  if (tools) await editAgentConfig(agent.id, (stored) => ({ ...stored, tools }), data);
  else await agentRepository.update(slug, orgId, data as Prisma.AgentUpdateInput);
  await writeAuditLog({
    actorUserId: userId,
    eventType: "AGENT_UPDATED",
    targetId: agent.id,
    description: `agent "${slug}" updated from an update-agent card (${changed.join(", ")})`,
    metadata: { changed },
  }).catch(() => {});
  log.info(`[update-agent] ${slug} updated by ${userId} fields=${changed.join(",")}`);

  return { ok: true, message: `Agent "${slug}" updated — changed ${changed.join(", ")}.`, ...(note ? { note } : {}) };
}

// ── Subagents ────────────────────────────────────────────────────────────────

async function createSubagent(params: Record<string, unknown>, userId: string): Promise<ApplyResult> {
  const name = kebab(str(params["name"]));
  const description = str(params["description"]);
  const systemPrompt = str(params["systemPrompt"]);
  const paramDescription = str(params["paramDescription"]);
  const paramName = kebab(str(params["paramName"])) || "question";

  if (!name || !isValidKebab(name)) {
    return { ok: false, error: `Invalid subagent name "${name}" — use lowercase letters, digits and single hyphens.` };
  }
  if (!description || !systemPrompt || !paramDescription) {
    return { ok: false, error: "Subagent description, system prompt and parameter description are all required." };
  }

  const orgId = await orgOf(userId);
  if (!orgId) return { ok: false, error: "Could not resolve your organization to create the subagent." };

  if (await subagentDefinitionRepository.findByName(name, orgId)) {
    return { ok: false, error: `A subagent named "${name}" already exists — nothing was created.` };
  }

  const resolved = await resolveTools(strList(params["tools"]), orgId, userId);
  const created = await subagentDefinitionRepository.create({
    name,
    description,
    systemPrompt: "",
    paramName,
    paramDescription,
    progressLabels: strList(params["progressLabels"]),
    tools: toConfigTools(resolved),
    createdByUserId: userId,
    org: { connect: { id: orgId } },
  });
  await withStoredPrompt(
    () => storeText({ orgId, userId }, "subagent-prompt", { orgId, subagentId: created.id }, { plain: systemPrompt, reason: "agent-tool-approved" }),
    (put) => subagentDefinitionRepository.update(name, orgId, { systemPrompt: put.marker }),
    { orgId, userId },
    () => prisma.subagentDefinition.delete({ where: { id: created.id } }),
  );

  await writeAuditLog({
    actorUserId: userId,
    eventType: "SUBAGENT_CREATED",
    targetId: created.id,
    description: `agent-authored subagent "${name}" approved from a create-subagent card`,
    metadata: { subagents: resolved.subagents, custom: resolved.custom },
  }).catch(() => {});
  log.info(`[create-subagent] created ${name} (id=${created.id}) owner=${userId} org=${orgId}`);

  const note = unknownToolsNote(resolved.unknown);
  return { ok: true, message: `Subagent "${name}" created.`, ...(note ? { note } : {}) };
}

async function updateSubagent(params: Record<string, unknown>, userId: string, approval: ToolApproval | undefined): Promise<ApplyResult> {
  const name = kebab(str(params["name"]));
  if (!name) return { ok: false, error: "The subagent's name is required." };

  const orgId = await orgOf(userId);
  if (!orgId) return { ok: false, error: "Could not resolve your organization." };

  const existing = await subagentDefinitionRepository.findByName(name, orgId);
  if (!existing) return { ok: false, error: `No subagent "${name}" in your workspace.` };

  // Mirrors canEditSubagent in routes/subagents.ts: creator, EDITOR share, agent admin.
  const share = await subagentShareRepository.findBySubagentAndUser(existing.id, userId);
  const mayEdit =
    existing.createdByUserId === userId || share?.role === "EDITOR" || (await isAgentAdmin(userId, existing.orgId));
  if (!mayEdit) {
    return { ok: false, error: `You don't have permission to change the subagent "${name}".` };
  }

  const data: Record<string, unknown> = {};
  const changed: string[] = [];
  for (const field of ["description", "paramName", "paramDescription"] as const) {
    const value = str(params[field]);
    if (value) {
      data[field] = field === "paramName" ? kebab(value) : value;
      changed.push(field);
    }
  }

  // Same prompt-change contract as update-agent (approvedPrompt).
  const prompt = approvedPrompt(params);
  if ("error" in prompt) return { ok: false, error: prompt.error };
  if (prompt.text !== undefined) {
    data["systemPrompt"] = (await storeText({ orgId, userId }, "subagent-prompt", { orgId, subagentId: existing.id }, { plain: prompt.text, reason: "agent-tool-approved", approval })).marker;
    changed.push("systemPrompt");
  }
  if (typeof params["enabled"] === "boolean") {
    data["enabled"] = params["enabled"];
    changed.push("enabled");
  }

  let note: string | undefined;
  if (params["tools"] !== undefined) {
    const resolved = await resolveTools(strList(params["tools"]), orgId, userId);
    data["tools"] = toConfigTools(resolved);
    changed.push("tools");
    note = unknownToolsNote(resolved.unknown);
  }

  if (changed.length === 0) {
    return { ok: false, error: "Nothing to change — no fields were supplied." };
  }

  await subagentDefinitionRepository.update(name, orgId, data);
  await writeAuditLog({
    actorUserId: userId,
    eventType: "SUBAGENT_UPDATED",
    targetId: existing.id,
    description: `subagent "${name}" updated from an update-subagent card (${changed.join(", ")})`,
    metadata: { changed },
  }).catch(() => {});
  log.info(`[update-subagent] ${name} updated by ${userId} fields=${changed.join(",")}`);

  return { ok: true, message: `Subagent "${name}" updated — changed ${changed.join(", ")}.`, ...(note ? { note } : {}) };
}

// ── MCP servers ──────────────────────────────────────────────────────────────

/**
 * Register an agent-proposed MCP server.
 *
 * No credentials are written here and none can be: `validateMcpProposal`
 * rejects the proposal outright if it carries anything secret-shaped, and the
 * McpServer row we create holds only the endpoint plus the NAMES of the headers
 * the user will fill. Connecting (i.e. supplying values, which are encrypted
 * per-user/per-agent in UserMcpConnection / AgentMcpConnection) stays a
 * browser → claw-auth action the user performs themselves.
 */
async function createMcp(params: Record<string, unknown>, userId: string): Promise<ApplyResult> {
  const { validateMcpProposal } = await import("xyne-claw-shared");
  const verdict = validateMcpProposal(params);
  if (!verdict.ok || !verdict.config) {
    return { ok: false, error: verdict.error ?? "This MCP server proposal was rejected." };
  }
  const cfg = verdict.config;

  // `type` is the connector key used everywhere else (tool prefixes, connection
  // lookups), so it has to be slug-shaped and unique.
  const type = kebab(cfg.name);
  if (!type || !isValidKebab(type)) {
    return { ok: false, error: `Could not derive a valid server identifier from "${cfg.name}".` };
  }
  if (isBuiltInConnector(type) || (await prisma.mcpServer.findFirst({ where: { type } }))) {
    return { ok: false, error: `An MCP server "${type}" is already registered — nothing was created.` };
  }
  // A custom connector belongs to the user's org (lib/connector-visibility.ts).
  const orgId = await orgOf(userId);
  if (!orgId) return { ok: false, error: "Could not resolve your organization to add the MCP server." };

  // A pending custom connector: it runs for no one until an admin of the org approves it
  // (/servers/publish-requests). Header names become the credential form the user fills.
  const created = await prisma.mcpServer.create({
    data: {
      name: cfg.name,
      type,
      url: cfg.url,
      transport: "http",
      ...(cfg.description ? { description: cfg.description } : {}),
      enabled: true,
      custom: {
        create: {
          org: { connect: { id: orgId } },
          ownerUserId: userId,
          credentialForm: { fields: cfg.headerNames.map((h) => ({ name: h, label: h, type: "password" })) },
          httpConfigTemplate: {
            url: cfg.url,
            headers: Object.fromEntries(cfg.headerNames.map((h) => [h, `{{${h}}}`])),
          },
        },
      },
    },
  });
  await clearConnectorTools(type);

  await writeAuditLog({
    actorUserId: userId,
    eventType: "MCP_SERVER_CREATED",
    targetId: created.id,
    description: `agent-proposed MCP server "${cfg.name}" (${type}) submitted for admin approval from a create-mcp card`,
    metadata: { url: cfg.url, headerNames: cfg.headerNames },
  }).catch(() => {});
  log.info(`[create-mcp] submitted ${type} by=${userId} headers=${cfg.headerNames.length} for admin approval`);

  const note =
    cfg.headerNames.length > 0
      ? `Once it is approved, add your credentials for ${cfg.headerNames.join(", ")} in Connections — the agent was never given them.`
      : undefined;
  return {
    ok: true,
    message: `MCP server "${cfg.name}" submitted for admin approval. It can't be used until a Claw admin approves it.`,
    ...(note ? { note } : {}),
  };
}

// ── Entry point ──────────────────────────────────────────────────────────────

/**
 * Apply an approved agent-authoring action. `userId` is the approver, already
 * verified by flow-action to be the signer of the pending action. `signed` is their device's
 * signature over this call, which the data plane asks for before a prompt a person signed changes;
 * with `params` when it was made over the call's sealed ones.
 */
export async function applyAgentToolAction(
  tool: string,
  params: Record<string, unknown>,
  userId: string,
  signed?: Omit<ToolApproval, "params"> & { params?: Record<string, unknown> },
): Promise<ApplyResult> {
  const approval = signed && { params, ...signed };
  try {
    switch (tool) {
      case "create-agent":
        return await createAgent(params, userId);
      case "clone-agent":
        return await cloneAgent(params, userId);
      case "update-agent":
        return await updateAgent(params, userId, approval);
      case "create-subagent":
        return await createSubagent(params, userId);
      case "update-subagent":
        return await updateSubagent(params, userId, approval);
      case "create-mcp":
        return await createMcp(params, userId);
      default:
        return { ok: false, error: `Unknown agent-authoring tool: ${tool}` };
    }
  } catch (err) {
    if (isPersonsText(err)) return { ok: false, reason: "device-signature-required", error: "A person edited this prompt, so the change needs your approval in Xyne Spaces: approve this in Xyne Spaces on the web." };
    if (err instanceof DataPlaneError && err.status < 500 && err.reason && /^(device-|signature-)/.test(err.reason)) {
      return { ok: false, reason: err.reason, error: "Approve this action from a browser that can sign it." };
    }
    const msg = errMsg(err);
    log.error(`[apply] ${tool} failed for user=${userId}: ${msg}`);
    return { ok: false, error: `Couldn't apply ${tool} just now — please try approving again.` };
  }
}

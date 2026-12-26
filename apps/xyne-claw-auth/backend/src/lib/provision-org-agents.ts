import type { Prisma } from "@prisma/client";
import { BRAIN_BUILDER_AGENT_SLUG, brainBuilderAgentDefinition } from "xyne-claw-shared/brain-builder";
import { CONFIG } from "../config.js";
import { prisma } from "../db.js";
import { createLogger } from "../logger.js";
import { getDefaultOrgId } from "./users-jit.js";
import { visibleToolsWhere } from "./connector-visibility.js";
import { builtInsFor } from "./sandbox-repo-configs.js";
import { copyStoredText } from "./data-plane.js";
import { agentRepository } from "../repositories/index.js";

const log = createLogger("provision-org-agents");

const DEFAULT_AGENT_SLUGS = ["ask-ai", "xyne-spaces-architect", "call-intelligence"] as const;

/**
 * The config an agent starts with in `orgId`: its source's, without what that org doesn't have: a sandbox
 * profile that isn't built in for it, and the connectors `types` with their `toolNames` (picked as `<type>`, `<type>__<tool>` or `<tool>`).
 */
function configFor(orgId: string, config: Prisma.JsonValue, types: readonly string[], toolNames: ReadonlySet<string>): Prisma.InputJsonValue {
  const copy = { ...((config ?? {}) as Record<string, unknown>) };
  if (typeof copy["sandboxRepo"] === "string" && !Object.hasOwn(builtInsFor(orgId), copy["sandboxRepo"])) delete copy["sandboxRepo"];
  if (!CONFIG.codeProfileOrgs.includes(orgId)) delete copy["sbxGitRepos"];
  const tools = copy["tools"];
  if (!tools || typeof tools !== "object" || types.length === 0) return copy as Prisma.InputJsonValue;
  const kept = Object.entries(tools).map(([kind, picks]) => [
    kind,
    Array.isArray(picks)
      ? picks.filter((pick) => !toolNames.has(String(pick)) && !types.some((type) => pick === type || String(pick).startsWith(`${type}__`)))
      : picks,
  ]);
  return { ...copy, tools: Object.fromEntries(kept) } as Prisma.InputJsonValue;
}

/**
 * Idempotent: copies `ask-ai`, `xyne-spaces-architect` and `call-intelligence`
 * into `orgId` from the default org's global agents and skills. Safe to call multiple
 * times — skips slugs that already exist with a prompt (one left without, its copy having
 * failed, is done again), and exits immediately when all are present.
 *
 * Copies: agent row, skills (with content), AgentSkill links, AgentTool links.
 * Does NOT copy: AgentProviderCredentials, spacesAppId/Token, signingSecret,
 * ownerUserId — those are org/installation-specific.
 */
export async function provisionDefaultAgents(orgId: string): Promise<void> {
  if (CONFIG.brainIngestEnabled) {
    await ensureBrainBuilderAgent(orgId).catch((err) =>
      log.error(`[provision-org-agents] brain-builder failed orgId=${orgId}`, { err }),
    );
  }
  const existing = await prisma.agent.findMany({
    where: { orgId, slug: { in: [...DEFAULT_AGENT_SLUGS] }, systemPrompt: { not: "" } },
    select: { slug: true },
  });

  const existingSlugs = new Set(existing.map((a) => a.slug));
  const toProvision = DEFAULT_AGENT_SLUGS.filter((s) => !existingSlugs.has(s));
  if (toProvision.length === 0) return;

  const defaultOrgId = await getDefaultOrgId();
  if (!defaultOrgId || defaultOrgId === orgId) return;

  const visibleTools = await visibleToolsWhere(orgId);
  const customTypes = (await prisma.mcpServer.findMany({ where: { custom: { orgId: defaultOrgId } }, select: { type: true } })).map((server) => server.type);
  const customTools = await prisma.tool.findMany({ where: { source: { in: customTypes.map((type) => `mcp:${type}`) } }, select: { name: true } });
  const customToolNames = new Set(customTools.map((tool) => tool.name));
  // A tool of the same name that the new org has keeps its pick.
  for (const tool of await prisma.tool.findMany({ where: { AND: [visibleTools, { name: { in: [...customToolNames] } }] }, select: { name: true } })) {
    customToolNames.delete(tool.name);
  }
  for (const slug of toProvision) {
    const source = await prisma.agent.findFirst({
      where: { slug, orgId: defaultOrgId, scope: "global" },
      include: {
        skills: {
          where: { skill: { scope: "global" } },
          include: { skill: true },
        },
        tools: { where: { tool: visibleTools } },
      },
    });

    if (!source) {
      log.warn(`[provision-org-agents] the default org has no global agent slug=${slug} — skipping`);
      continue;
    }

    const newAgent = await prisma.agent.upsert({
      where: { orgId_slug: { orgId, slug } },
      create: {
        slug,
        orgId,
        name: source.name,
        description: source.description,
        // The copy of the source's text, below: a new agent's prompt starts at the data plane.
        systemPrompt: "",
        scope: source.scope,
        color: source.color,
        config: configFor(orgId, source.config, customTypes, customToolNames),
        delegationTier: source.delegationTier,
        kbScope: source.kbScope,
        enabled: source.enabled,
      },
      update: {},
    });
    if (newAgent.systemPrompt === "") {
      const put = await copyStoredText("agent-prompt", { orgId: source.orgId, agentId: source.id }, { orgId, agentId: newAgent.id }, "provision");
      if (put) await agentRepository.createAndActivatePromptVersion({ agentId: newAgent.id, put });
    }

    for (const agentSkill of source.skills) {
      const sk = agentSkill.skill;
      const newSkill = await prisma.skill.upsert({
        where: { orgId_slug: { orgId, slug: sk.slug } },
        create: {
          slug: sk.slug,
          orgId,
          name: sk.name,
          description: sk.description,
          content: "",
          source: sk.source,
          scope: sk.scope,
          enabled: sk.enabled,
        },
        update: {},
      });
      if (newSkill.content === "") {
        const put = await copyStoredText("skill-body", { orgId: sk.orgId, skillId: sk.id }, { orgId, skillId: newSkill.id }, "provision");
        if (put) await prisma.skill.update({ where: { id: newSkill.id }, data: { content: put.marker } });
      }
      await prisma.agentSkill.upsert({
        where: { agentId_skillId: { agentId: newAgent.id, skillId: newSkill.id } },
        create: { agentId: newAgent.id, skillId: newSkill.id },
        update: {},
      });
    }

    for (const at of source.tools) {
      await prisma.agentTool.upsert({
        where: { agentId_toolId: { agentId: newAgent.id, toolId: at.toolId } },
        create: { agentId: newAgent.id, toolId: at.toolId, permission: at.permission },
        update: { permission: at.permission },
      });
    }

    log.info(`[provision-org-agents] provisioned slug=${slug} orgId=${orgId} skills=${source.skills.length} tools=${source.tools.length}`);
  }
}

/**
 * The brain-builder ("Brain") agent, from its definition in code (xyne-claw-shared/brain-builder):
 * created in `orgId` when missing, and its prompt, tools and wording kept in step with the code. The
 * model settings an admin chose for it stay.
 * Like the other built-in agents it posts in a workspace only once a workspace admin adds it to
 * Spaces there (agents.ts register-in-spaces).
 */
export async function ensureBrainBuilderAgent(orgId: string): Promise<void> {
  const def = brainBuilderAgentDefinition();
  const existing = await prisma.agent.findUnique({
    where: { orgId_slug: { orgId, slug: BRAIN_BUILDER_AGENT_SLUG } },
    select: { id: true, name: true, description: true, systemPrompt: true, config: true, scope: true, ownerUserId: true, _count: { select: { skills: true, tools: true, shares: true, collections: true, mcpConnections: true } } },
  });
  const config = withChosenModel(def.config, existing?.config) as Prisma.InputJsonValue;
  if (!existing) {
    await prisma.agent.create({
      data: {
        slug: BRAIN_BUILDER_AGENT_SLUG,
        orgId,
        name: def.name,
        description: def.description,
        systemPrompt: def.systemPrompt,
        scope: def.scope,
        color: def.color,
        config,
      },
    });
    log.info(`[provision-org-agents] provisioned slug=${BRAIN_BUILDER_AGENT_SLUG} orgId=${orgId}`);
    return;
  }
  const same =
    existing.name === def.name &&
    existing.description === def.description &&
    existing.systemPrompt === def.systemPrompt &&
    existing.scope === def.scope &&
    existing.ownerUserId === null &&
    Object.values(existing._count).every((count) => count === 0) &&
    stableJson(existing.config) === stableJson(config);
  if (same) return;
  // Everything that decides what it does and who may change it: an agent someone made under this name before is taken over whole.
  await prisma.$transaction([
    prisma.agentSkill.deleteMany({ where: { agentId: existing.id } }),
    prisma.agentTool.deleteMany({ where: { agentId: existing.id } }),
    prisma.agentShare.deleteMany({ where: { agentId: existing.id } }),
    prisma.agentCollection.deleteMany({ where: { agentId: existing.id } }),
    prisma.agentMcpConnection.deleteMany({ where: { agentId: existing.id } }),
    prisma.agent.update({
      where: { id: existing.id },
      data: { name: def.name, description: def.description, systemPrompt: def.systemPrompt, scope: def.scope, ownerUserId: null, config },
    }),
  ]);
  log.info(`[provision-org-agents] updated slug=${BRAIN_BUILDER_AGENT_SLUG} orgId=${orgId}`);
}

/** The Brain agent's config with the model settings of `sent`: all an agent admin may change of it. */
export const builtInAgentConfig = (sent: unknown): Prisma.InputJsonValue => withChosenModel(brainBuilderAgentDefinition().config, sent) as Prisma.InputJsonValue;

/** What the agent's Provider and Model cards save besides `modelSettings`: which provider and model runs it, and what happens when one fails. */
const MODEL_CHOICE_KEYS = [
  "provider",
  "providerOrder",
  "providerAlwaysOn",
  "providerFallbackToSpaces",
  "automationProvider",
  "fastModeProfile",
  "subagentProviderMode",
  "localHarnessModels",
] as const;

/**
 * The agent's config from the code, with the model settings already saved on it: this runs on every
 * org, workspace and user sync, which must not undo an admin's choice. Only these keys are kept: its
 * tools always come from the code. The code's model settings fill in only what is missing: the agent is
 * created with them saved, so changing one in the code later does not change it for existing orgs.
 */
export function withChosenModel(fromCode: { modelSettings: Record<string, unknown> }, saved: unknown): Record<string, unknown> {
  const config: Record<string, unknown> = { ...fromCode };
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return config;
  const chosen = saved as Record<string, unknown>;
  for (const key of MODEL_CHOICE_KEYS) if (chosen[key] !== undefined) config[key] = chosen[key];
  const settings = chosen["modelSettings"];
  if (settings && typeof settings === "object" && !Array.isArray(settings)) config["modelSettings"] = { ...fromCode.modelSettings, ...settings };
  return config;
}

/** JSON with object keys sorted (Postgres jsonb does not keep key order). */
function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );
}

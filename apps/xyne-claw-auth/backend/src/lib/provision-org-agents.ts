import type { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { createLogger } from "../logger.js";
import { getDefaultOrgId } from "./users-jit.js";
import { copyStoredText } from "./data-plane.js";
import { agentRepository } from "../repositories/index.js";

const log = createLogger("provision-org-agents");

const DEFAULT_AGENT_SLUGS = ["ask-ai", "xyne-spaces-architect", "call-intelligence"] as const;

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
  const existing = await prisma.agent.findMany({
    where: { orgId, slug: { in: [...DEFAULT_AGENT_SLUGS] }, systemPrompt: { not: "" } },
    select: { slug: true },
  });

  const existingSlugs = new Set(existing.map((a) => a.slug));
  const toProvision = DEFAULT_AGENT_SLUGS.filter((s) => !existingSlugs.has(s));
  if (toProvision.length === 0) return;

  const defaultOrgId = await getDefaultOrgId();
  if (!defaultOrgId || defaultOrgId === orgId) return;

  for (const slug of toProvision) {
    const source = await prisma.agent.findFirst({
      where: { slug, orgId: defaultOrgId, scope: "global" },
      include: {
        skills: {
          where: { skill: { scope: "global" } },
          include: { skill: true },
        },
        tools: true,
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
        config: (source.config ?? {}) as Prisma.InputJsonValue,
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

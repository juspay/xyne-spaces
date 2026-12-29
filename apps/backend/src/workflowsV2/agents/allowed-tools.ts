import type { AgentToolDescriptor } from '@xyne/workflow-sdk/agents/host';
import { db } from '@/database/client';
import { fetchClawAgentRunTools } from '@/services/clawAgentService';
import type { ClawRunToolLimit } from '@/services/clawAgentService';

/**
 * What an agent step may let its run use (`allowedTools`), and how claw receives it.
 *
 * An agent step names the tools, skills, sub-agents, agents it may call and knowledge its run may
 * use. The list is part of the workflow, so go-live approval sees it and an edit to it is approved
 * again; claw runs the agent with only what is both its own and on the list, so something added to
 * the agent later is not on it (xyne-claw-shared run-tool-limit.ts). An id says what it is, in
 * claw's own names: `subagent:<name>`, `direct:<tool>`, `custom:<slug>`, `agent:<slug>`,
 * `skill:<slug>`, `kb:<collection id>`, or `kb:all` for an agent that reads all the knowledge of
 * whoever it runs as.
 */

const KINDS = {
  subagent: 'subagents',
  direct: 'direct',
  custom: 'custom',
  agent: 'callableAgents',
  skill: 'skills',
  kb: 'collections',
} as const;
type Kind = keyof typeof KINDS;

/** The step's list as claw takes it. Ids of no known kind allow nothing. */
export function toClawAllowedTools(ids: readonly string[]): ClawRunToolLimit {
  const out: ClawRunToolLimit = {
    subagents: [],
    direct: [],
    custom: [],
    callableAgents: [],
    skills: [],
    collections: [],
    allKnowledge: false,
  };
  for (const id of ids) {
    const at = id.indexOf(':');
    const kind = id.slice(0, at) as Kind;
    const name = id.slice(at + 1);
    // Own keys only: `in` would also take `constructor` and the other names every object inherits.
    if (at <= 0 || !name || !Object.prototype.hasOwnProperty.call(KINDS, kind)) continue;
    if (kind === 'kb' && name === 'all') {
      out.allKnowledge = true;
      continue;
    }
    const list = out[KINDS[kind]];
    if (!list.includes(name)) list.push(name);
  }
  return out;
}

/**
 * What a run of `agentSlug` can be limited to, as claw enforces it (GET /internal/agents/run-tools).
 * An orchestrator with nothing selected has no tool list to pick from: only its skills and knowledge.
 */
export async function listClawAgentTools(
  workspaceId: string,
  agentSlug: string
): Promise<AgentToolDescriptor[]> {
  const run = await fetchClawAgentRunTools(workspaceId, agentSlug);
  if (!run) return [];
  const tools: AgentToolDescriptor[] = [
    ...(run.tools?.subagents ?? []).map((name) => ({
      id: `subagent:${name}`,
      name,
      kind: 'Sub-agent',
    })),
    ...(run.tools?.direct ?? []).map((name) => ({ id: `direct:${name}`, name, kind: 'Tool' })),
    ...(run.tools?.custom ?? []).map((name) => ({ id: `custom:${name}`, name, kind: 'Tool' })),
    ...(run.tools?.callableAgents ?? []).map((name) => ({
      id: `agent:${name}`,
      name,
      kind: 'Agent it can call',
    })),
    ...run.skills.map((skill) => ({ id: `skill:${skill.slug}`, name: skill.name, kind: 'Skill' })),
  ];
  if (run.kbScope === 'USER') {
    tools.push({ id: 'kb:all', name: 'All knowledge it can read', kind: 'Knowledge' });
    return tools;
  }
  if (run.collections.length > 0) {
    const named = await db.collection.findMany({
      where: { id: { in: run.collections }, workspaceId },
      select: { id: true, name: true },
    });
    const names = new Map(named.map((row) => [row.id, row.name]));
    for (const id of run.collections)
      tools.push({ id: `kb:${id}`, name: names.get(id) ?? id, kind: 'Knowledge' });
  }
  return tools;
}

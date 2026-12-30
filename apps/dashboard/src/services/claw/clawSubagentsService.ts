import { clawApiRequest } from './clawRequest';
import { sealedClawCreate, withSealedClawTexts } from './clawDevice';
import type { SubagentDef, SubagentInputBody, SubagentShareEntry } from './clawSubagentsTypes';

export const listClawSubagents = (userId: string): Promise<SubagentDef[]> =>
  clawApiRequest<SubagentDef[]>('/subagents', { userId });

export const getClawSubagent = (name: string, userId: string): Promise<SubagentDef> =>
  clawApiRequest<SubagentDef>(`/subagents/${encodeURIComponent(name)}`, { userId });

export const createClawSubagent = async (
  payload: SubagentInputBody,
  userId: string,
): Promise<SubagentDef> =>
  clawApiRequest<SubagentDef>('/subagents', {
    method: 'POST',
    userId,
    body: JSON.stringify(
      await sealedClawCreate(payload, { systemPrompt: ['subagent-prompt', {}] }),
    ),
  });

export const updateClawSubagent = async (
  name: string,
  payload: SubagentInputBody,
  userId: string,
): Promise<SubagentDef> =>
  clawApiRequest<SubagentDef>(`/subagents/${encodeURIComponent(name)}`, {
    method: 'PUT',
    userId,
    body: JSON.stringify(
      await withSealedClawTexts(payload, {
        systemPrompt: ['subagent-prompt', { subagentName: name }],
      }),
    ),
  });

export const enableClawSubagent = (name: string, userId: string): Promise<SubagentDef> =>
  clawApiRequest<SubagentDef>(`/subagents/${encodeURIComponent(name)}/enable`, {
    method: 'POST',
    userId,
  });

export const disableClawSubagent = async (
  subagent: Pick<SubagentDef, 'id' | 'name'>,
  userId: string,
): Promise<void> => {
  await clawApiRequest<unknown>(`/subagents/${encodeURIComponent(subagent.name)}`, {
    method: 'DELETE',
    shown: subagent,
    approves: 'subagent-delete',
    userId,
  });
};

export const deleteClawSubagent = disableClawSubagent;

export const listClawSubagentShares = (
  name: string,
  userId: string,
): Promise<SubagentShareEntry[]> =>
  clawApiRequest<SubagentShareEntry[]>(`/subagents/${encodeURIComponent(name)}/shares`, {
    userId,
  });

export const addClawSubagentShare = (
  subagent: Pick<SubagentDef, 'id' | 'name'>,
  userIdOrEmail: string,
  userId: string,
): Promise<SubagentShareEntry> =>
  clawApiRequest<SubagentShareEntry>(`/subagents/${encodeURIComponent(subagent.name)}/shares`, {
    method: 'POST',
    userId,
    shown: subagent,
    approves: 'subagent-share',
    body: JSON.stringify({ userIdOrEmail, role: 'EDITOR' }),
  });

export const removeClawSubagentShare = async (
  name: string,
  targetUserId: string,
  userId: string,
): Promise<void> => {
  await clawApiRequest<unknown>(
    `/subagents/${encodeURIComponent(name)}/shares/${encodeURIComponent(targetUserId)}`,
    { method: 'DELETE', userId },
  );
};

export interface SubagentTemplate {
  id: string;
  title: string;
  summary: string;
  defaultName: string;
}

export const listClawSubagentTemplates = (userId: string): Promise<SubagentTemplate[]> =>
  clawApiRequest<SubagentTemplate[]>('/subagents/templates', { userId });

export const cloneClawSubagentTemplate = (
  id: string,
  name: string,
  userId: string,
): Promise<SubagentDef> =>
  clawApiRequest<SubagentDef>(`/subagents/templates/${encodeURIComponent(id)}/clone`, {
    method: 'POST',
    userId,
    body: JSON.stringify({ name }),
  });

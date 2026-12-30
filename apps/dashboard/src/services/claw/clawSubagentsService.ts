import { clawApiRequest } from './clawRequest';
import { textSlot } from '../../../../../packages/xyne-claw-shared/browser/device';
import { sealedClawCreate, withSealedClawTexts } from './clawDevice';
import type { SubagentDef, SubagentInputBody, SubagentShareEntry } from './clawSubagentsTypes';

export const listClawSubagents = (userId: string): Promise<SubagentDef[]> =>
  clawApiRequest<SubagentDef[]>('/subagents', { userId, texts: 'subagent' });

export const getClawSubagent = (name: string, userId: string): Promise<SubagentDef> =>
  clawApiRequest<SubagentDef>(`/subagents/${encodeURIComponent(name)}`, {
    userId,
    texts: 'subagent',
  });

export const createClawSubagent = async (
  payload: SubagentInputBody,
  userId: string,
): Promise<SubagentDef> =>
  clawApiRequest<SubagentDef>('/subagents', {
    texts: 'subagent',
    method: 'POST',
    userId,
    body: JSON.stringify(
      await sealedClawCreate(payload, { systemPrompt: ['subagent-prompt', {}] }),
    ),
  });

export const updateClawSubagent = async (
  { id, name }: Pick<SubagentDef, 'id' | 'name'>,
  payload: SubagentInputBody,
  userId: string,
): Promise<SubagentDef> =>
  clawApiRequest<SubagentDef>(`/subagents/${encodeURIComponent(name)}`, {
    texts: 'subagent',
    method: 'PUT',
    userId,
    body: JSON.stringify(
      await withSealedClawTexts(payload, {
        systemPrompt: [
          'subagent-prompt',
          { subagentName: name },
          id && textSlot.subagentPrompt(id),
        ],
      }),
    ),
  });

export const enableClawSubagent = (name: string, userId: string): Promise<SubagentDef> =>
  clawApiRequest<SubagentDef>(`/subagents/${encodeURIComponent(name)}/enable`, {
    texts: 'subagent',
    method: 'POST',
    userId,
  });

export const disableClawSubagent = async (name: string, userId: string): Promise<void> => {
  await clawApiRequest<unknown>(`/subagents/${encodeURIComponent(name)}`, {
    method: 'DELETE',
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
  name: string,
  userIdOrEmail: string,
  userId: string,
): Promise<SubagentShareEntry> =>
  clawApiRequest<SubagentShareEntry>(`/subagents/${encodeURIComponent(name)}/shares`, {
    method: 'POST',
    userId,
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
    texts: 'subagent',
    method: 'POST',
    userId,
    body: JSON.stringify({ name }),
  });

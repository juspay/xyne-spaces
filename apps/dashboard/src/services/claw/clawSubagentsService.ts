import { handleTarget } from '../../../../../packages/xyne-claw-shared/browser/device';
import { clawApiRequest } from './clawRequest';
import { clawAdminRequest, sealedClawCreate, withSealedClawTexts } from './clawDevice';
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

/** An agent admin turning off another person's approves it with their passkey. */
export const disableClawSubagent = async (
  { id = '', name }: Pick<SubagentDef, 'id' | 'name'>,
  userId: string,
): Promise<void> => {
  await clawAdminRequest(
    userId,
    {
      role: 'agent-admin',
      action: 'subagent-delete',
      target: handleTarget({ id, slug: name }),
      words: `turn off the subagent ${name}`,
    },
    `/subagents/${encodeURIComponent(name)}`,
    { method: 'DELETE' },
  );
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
    method: 'POST',
    userId,
    body: JSON.stringify({ name }),
  });

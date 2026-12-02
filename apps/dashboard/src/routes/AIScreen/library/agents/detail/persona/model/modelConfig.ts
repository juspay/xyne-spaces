import {
  applyModelProvider,
  readModelProviderDraft,
  type ModelProviderDraft,
} from '@/services/claw/modelProviderConfig';

export type AutomationMode = 'chat' | 'platform';

export interface ModelCardDraft extends ModelProviderDraft {
  automationMode: AutomationMode;
  /** modelSettings.model — a platform-proxy model id; '' = platform default. */
  model: string;
}

export function readModelCardDraft(config: Record<string, unknown> | undefined): ModelCardDraft {
  const base = readModelProviderDraft(config);
  const raw = (config ?? {})['automationProvider'];
  const model = (config?.['modelSettings'] as Record<string, unknown> | undefined)?.['model'];
  return {
    ...base,
    automationMode: raw === 'platform' ? 'platform' : 'chat',
    model: typeof model === 'string' ? model : '',
  };
}

export function applyModelCard(
  config: Record<string, unknown> | undefined,
  draft: ModelCardDraft,
): Record<string, unknown> {
  const next = applyModelProvider(config, draft);
  // applyModelProvider only carries the stored model through; an edit replaces it.
  const settings = { ...(next['modelSettings'] as Record<string, unknown> | undefined) };
  if (draft.model.trim()) settings['model'] = draft.model.trim();
  else delete settings['model'];
  if (Object.keys(settings).length > 0) next['modelSettings'] = settings;
  else delete next['modelSettings'];
  if (draft.automationMode === 'platform') next['automationProvider'] = 'platform';
  else delete next['automationProvider'];
  return next;
}

export function modelCardDirty(
  config: Record<string, unknown> | undefined,
  draft: ModelCardDraft,
): boolean {
  return JSON.stringify(readModelCardDraft(config)) !== JSON.stringify(draft);
}

export const ALWAYS_ON_OPTIONS = [
  { value: 'always', label: 'Always on' },
  { value: 'upgrade', label: 'On /upgrade' },
] as const;

export const SUBAGENT_OPTIONS = [
  { value: 'spaces', label: 'Spaces default' },
  { value: 'parent', label: 'Follow parent' },
] as const;

export const AUTOMATION_OPTIONS = [
  { value: 'chat', label: 'Same as chat' },
  { value: 'platform', label: 'Platform default' },
] as const;

import { createLocalPreference } from './localPreference';

export type AgentItemsOpenMode = 'dialog' | 'side-panel';

export const AGENT_ITEMS_OPEN_MODE_KEY = 'xyne:agent-items-open-mode';

const openMode = createLocalPreference<AgentItemsOpenMode>(
  AGENT_ITEMS_OPEN_MODE_KEY,
  'dialog',
  stored => (stored === 'side-panel' ? 'side-panel' : 'dialog'),
);

export const getAgentItemsOpenMode = openMode.get;
export const setAgentItemsOpenMode = openMode.set;
export const useAgentItemsOpenMode = openMode.use;

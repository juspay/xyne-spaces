export type DigitalTwinTabId =
  | 'memories'
  | 'proposals'
  | 'replies'
  | 'persona'
  | 'metrics'
  | 'settings';

export interface DigitalTwinTab {
  id: DigitalTwinTabId;
  label: string;
}

export const DIGITAL_TWIN_TABS: readonly DigitalTwinTab[] = [
  { id: 'memories', label: 'Memories' },
  { id: 'proposals', label: 'Proposals' },
  { id: 'replies', label: 'Replies' },
  { id: 'persona', label: 'Persona' },
  { id: 'metrics', label: 'Metrics' },
  { id: 'settings', label: 'Settings' },
];

export const DEFAULT_DIGITAL_TWIN_TAB: DigitalTwinTabId = 'memories';

export type MemoriesView = 'list' | 'hot' | 'graph';

export const MEMORIES_VIEWS: readonly MemoriesView[] = ['list', 'hot', 'graph'];

/** Hot, Recall and Graph used to be tabs; old ?tab= links land on Memories. */
const LEGACY_TABS = new Set(['hot', 'recall', 'graph']);

export function resolveDigitalTwinTab(raw: string | null): DigitalTwinTabId {
  if (raw && LEGACY_TABS.has(raw)) return 'memories';
  const match = DIGITAL_TWIN_TABS.find(tab => tab.id === raw);
  return match ? match.id : DEFAULT_DIGITAL_TWIN_TAB;
}

export function resolveMemoriesView(view: string | null, legacyTab: string | null): MemoriesView {
  const v = view ?? legacyTab;
  return MEMORIES_VIEWS.find(m => m === v) ?? 'list';
}

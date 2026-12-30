import { describe, expect, it } from 'vitest';
import type { AvailableTools } from '@/services/claw/clawToolsTypes';
import { readToolSelection } from '../../../agents/create/agentDraft';
import { buildBuiltinCatalog, enableEntry, isEntryEnabled, selectedTools } from './builtinCatalog';

const UNREGISTERED = ['deep-research', 'genius-analytics', 'genius-investigation'];

const catalog = {
  integrations: [],
  customGroups: [
    { source: 'custom:web-search', tools: [{ slug: 'web-search', name: 'Web Search' }] },
    { source: 'custom:visualize', tools: [{ slug: 'visualize', name: 'Visualize' }] },
  ],
} as unknown as AvailableTools;

describe('a saved selection with slugs the catalog does not have', () => {
  const selection = readToolSelection({ tools: { custom: [...UNREGISTERED, 'web-search'] } });
  const [webSearch, visualize] = buildBuiltinCatalog(catalog);

  it('shows only the tools the catalog has', () => {
    expect(selectedTools(selection, webSearch!).map(tool => tool.slug)).toEqual(['web-search']);
    expect(isEntryEnabled(selection, visualize!)).toBe(false);
  });

  it('can still be edited', () => {
    const next = enableEntry(selection, visualize!);
    expect(next.custom).toEqual([...UNREGISTERED, 'web-search', 'visualize']);
  });
});

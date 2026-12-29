jest.mock('@/database/client', () => ({
  db: { collection: { findMany: jest.fn(async () => [{ id: 'col_1', name: 'Help centre' }]) } },
}));
jest.mock('@/services/clawAgentService', () => ({ fetchClawAgentRunTools: jest.fn() }));

import { fetchClawAgentRunTools } from '@/services/clawAgentService';
import { listClawAgentTools, toClawAllowedTools } from './allowed-tools';

const runTools = fetchClawAgentRunTools as jest.Mock;
const none = {
  subagents: [],
  direct: [],
  custom: [],
  callableAgents: [],
  skills: [],
  collections: [],
  allKnowledge: false,
};

describe('toClawAllowedTools', () => {
  it("sorts the ids into claw's lists, once each", () => {
    expect(
      toClawAllowedTools([
        'subagent:spaces',
        'direct:spaces-create-ticket',
        'custom:web-search',
        'agent:helper',
        'skill:triage',
        'kb:col_1',
        'custom:web-search',
      ])
    ).toEqual({
      subagents: ['spaces'],
      direct: ['spaces-create-ticket'],
      custom: ['web-search'],
      callableAgents: ['helper'],
      skills: ['triage'],
      collections: ['col_1'],
      allKnowledge: false,
    });
  });

  it('allows nothing for an empty list, and ignores ids of no known kind', () => {
    expect(toClawAllowedTools([])).toEqual(none);
    expect(toClawAllowedTools(['spaces', 'tool:jira', 'custom:', ':x'])).toEqual(none);
    // Names every object inherits are not kinds.
    expect(toClawAllowedTools(['constructor:x', 'toString:x', '__proto__:x'])).toEqual(none);
  });

  it('reads kb:all as all the knowledge the agent reads', () => {
    expect(toClawAllowedTools(['kb:all']).allKnowledge).toBe(true);
  });
});

describe('listClawAgentTools', () => {
  it("offers what claw would let the run use, in claw's ids", async () => {
    runTools.mockResolvedValue({
      tools: {
        subagents: ['spaces'],
        direct: ['spaces-create-ticket'],
        custom: ['web-search'],
        callableAgents: ['helper'],
      },
      skills: [{ slug: 'triage', name: 'Triage' }],
      kbScope: 'COLLECTIONS',
      collections: ['col_1'],
    });
    expect(await listClawAgentTools('ws_1', 'support')).toEqual([
      { id: 'subagent:spaces', name: 'spaces', kind: 'Sub-agent' },
      { id: 'direct:spaces-create-ticket', name: 'spaces-create-ticket', kind: 'Tool' },
      { id: 'custom:web-search', name: 'web-search', kind: 'Tool' },
      { id: 'agent:helper', name: 'helper', kind: 'Agent it can call' },
      { id: 'skill:triage', name: 'Triage', kind: 'Skill' },
      { id: 'kb:col_1', name: 'Help centre', kind: 'Knowledge' },
    ]);
    expect(runTools).toHaveBeenCalledWith('ws_1', 'support');
  });

  it('offers kb:all for an agent that reads the knowledge of whoever it runs as, and no tools for an unrestricted orchestrator', async () => {
    runTools.mockResolvedValue({ tools: null, skills: [], kbScope: 'USER', collections: [] });
    expect(await listClawAgentTools('ws_1', 'support')).toEqual([
      { id: 'kb:all', name: 'All knowledge it can read', kind: 'Knowledge' },
    ]);
  });

  it('offers nothing for an agent not added to the workspace', async () => {
    runTools.mockResolvedValue(null);
    expect(await listClawAgentTools('ws_1', 'support')).toEqual([]);
  });
});

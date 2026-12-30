import { ClawAgentProvider } from './claw-provider';
import { runS2SClawAgent } from '@/services/clawAgentService';

// The SDK root is ESM, which jest does not load; only the schema helper is used at load time.
jest.mock('@xyne/workflow-sdk', () => ({ withOptions: (schema: unknown) => schema }), {
  virtual: true,
});
jest.mock('@xyne/workflow-sdk/agents/host', () => ({ BaseAgentProvider: class {} }), {
  virtual: true,
});
jest.mock('@/config/env', () => ({ config: { xyneClaw: { callbackUrl: 'http://spaces.local' } } }));
jest.mock('@/database/client', () => ({
  db: { workflowExecution: { findUnique: jest.fn(async () => ({ createdBy: 'u_1' })) } },
}));
jest.mock('@/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('@/services/clawAgentService', () => ({
  runS2SClawAgent: jest.fn(async () => ({ success: true })),
}));
jest.mock('@/automations/services/agent-attachment.service', () => ({
  parseAgentAttachments: jest.fn(() => []),
}));
jest.mock('./agent-runs', () => ({
  workflowAgentRuns: { registerIn: jest.fn(async () => 'run-1') },
}));
jest.mock('../encryption/workflowTransit', () => ({ workflowTransitRequired: () => false }));
jest.mock('./identity', () => ({
  listDispatchableClawAgents: jest.fn(),
  resolveClawRunIdentity: jest.fn(async () => ({ userId: 'agent-user' })),
}));

const none = {
  subagents: [],
  direct: [],
  custom: [],
  callableAgents: [],
  skills: [],
  collections: [],
  allKnowledge: false,
};
const ctx = {
  runtime: {
    executionId: 'exec-1',
    stepName: 'ai_ask_about_payments',
    attributes: { workspaceId: 'ws_1' },
  },
  log: { info: jest.fn(), warn: jest.fn() },
} as never;

/** An Ask AI turn as the SDK's agent step hands it over: a reply in its conversation. */
const turn = (n: number, allowedTools?: string[]) =>
  ({
    task: n === 0 ? 'Answer their questions.' : 'And for a cancelled trip?',
    attachments: [],
    expectJson: false,
    signal: new AbortController().signal,
    conversation: { id: 'conv-1', turn: n },
    ...(allowedTools ? { allowedTools } : {}),
  }) as never;

const sent = () => jest.mocked(runS2SClawAgent).mock.calls.map(([req]) => req);

describe('an Ask AI conversation sent to claw', () => {
  beforeEach(() => jest.mocked(runS2SClawAgent).mockClear());

  it('limits every turn of a step with an empty list to nothing, in one conversation', async () => {
    const provider = new ClawAgentProvider();
    await provider.dispatch({ agentSlug: 'support-ai' } as never, turn(0, []), ctx);
    await provider.dispatch({ agentSlug: 'support-ai' } as never, turn(1, []), ctx);
    const [first, second] = sent();
    expect(first?.allowedTools).toEqual(none);
    expect(second?.allowedTools).toEqual(none);
    expect(first?.conversationId).toBeDefined();
    expect(second?.conversationId).toBe(first?.conversationId);
    expect(second?.sessionId).not.toBe(first?.sessionId);
  });

  it('sends the tools its author picked with every turn', async () => {
    const provider = new ClawAgentProvider();
    await provider.dispatch(
      { agentSlug: 'support-ai' } as never,
      turn(0, ['subagent:spaces', 'kb:c1']),
      ctx
    );
    await provider.dispatch(
      { agentSlug: 'support-ai' } as never,
      turn(1, ['subagent:spaces', 'kb:c1']),
      ctx
    );
    for (const req of sent()) {
      expect(req.allowedTools).toEqual({ ...none, subagents: ['spaces'], collections: ['c1'] });
    }
  });

  it('sends no limit for a step with no list, as before', async () => {
    await new ClawAgentProvider().dispatch({ agentSlug: 'support-ai' } as never, turn(0), ctx);
    expect(sent()[0]).not.toHaveProperty('allowedTools');
  });
});

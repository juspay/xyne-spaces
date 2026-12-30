import { runS2SClawAgent } from '@/services/clawAgentService';
import { workflowTransitRequired } from '../encryption/workflowTransit';
import { ClawAgentProvider, collectClawResult, withJsonResult } from './claw-provider';

// The SDK root is ESM, which jest does not load; only the schema helper is used at load time.
jest.mock('@xyne/workflow-sdk', () => ({ withOptions: (schema: unknown) => schema }), {
  virtual: true,
});
jest.mock('@xyne/workflow-sdk/agents/host', () => ({ BaseAgentProvider: class {} }), {
  virtual: true,
});
jest.mock('@/config/env', () => ({
  config: { xyneClaw: { callbackUrl: 'http://spaces.test' } },
}));
jest.mock('@/database/client', () => ({
  db: { workflowExecution: { findUnique: jest.fn(async () => ({ createdBy: 'user-1' })) } },
}));
jest.mock('@/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('@/services/clawAgentService', () => ({ runS2SClawAgent: jest.fn() }));
jest.mock('@/automations/services/agent-attachment.service', () => ({
  parseAgentAttachments: jest.fn(() => []),
  AGENT_ATTACHMENT_MAX_TOTAL_BYTES: 100,
}));
jest.mock('../encryption/workflowTransit', () => ({
  workflowTransitRequired: jest.fn(() => false),
  isStorageCiphertext: () => false,
}));
jest.mock('./agent-runs', () => ({
  workflowAgentRuns: { registerIn: jest.fn(async () => 'run-1') },
}));
jest.mock('./identity', () => ({
  listDispatchableClawAgents: jest.fn(),
  resolveClawRunIdentity: jest.fn(async () => ({ userId: 'bot-1' })),
}));

const json = { outputType: 'json' };
const record = { provider: 'claw', attempt: 0, externalRef: 'run-1' };
const ctx = { log: { info: jest.fn(), warn: jest.fn() } } as never;

describe('withJsonResult', () => {
  it('saves a JSON answer as JSON, a note before it left out', () => {
    const payload = {
      status: 'completed',
      result: 'Checked the order.\n{"decision":"approve","amount":500}',
    };
    expect(withJsonResult(payload, json)).toEqual({
      status: 'completed',
      result: { decision: 'approve', amount: 500 },
    });
  });

  it.each([
    ['a text answer', { outputType: 'string' }, 'Approve it'],
    ['no outputType', {}, '{"decision":"approve"}'],
    ['a JSON step whose answer holds no JSON', json, 'no json here'],
  ])('keeps %s as it came', (_name, config, result) => {
    const payload = { status: 'completed', result };
    expect(withJsonResult(payload, config)).toBe(payload);
  });

  it('is read back as the same JSON text', async () => {
    const payload = withJsonResult(
      { status: 'completed', result: '{"decision":"approve","amount":500}' },
      json
    );
    const run = await collectClawResult({ action: 'approve', data: payload }, record, json, ctx);
    expect(JSON.parse(run.text)).toEqual({ decision: 'approve', amount: 500 });
  });
});

describe('dispatch: the step\'s files', () => {
  const file = { name: 'prd.md', mimeType: 'text/markdown', handle: 'workflows/attachments/ws/k1' };
  const buffer = jest.fn(async (_file: unknown, _opts: { maxBytes: number }) => Buffer.from('hello'));
  const runCtx = {
    runtime: { executionId: 'exec-1', stepName: 'Plan', attributes: { workspaceId: 'ws' } },
    files: { buffer },
  } as never;
  const dispatch = (input: object) =>
    new ClawAgentProvider().dispatch({ agentSlug: 'planner' }, { task: 'Plan it', ...input } as never, runCtx);

  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(runS2SClawAgent).mockResolvedValue({ success: true });
  });

  it('reads them through the run and sends their bytes, within one shared limit', async () => {
    await dispatch({ attachments: [file, { ...file, name: 'notes.md' }] });
    expect(buffer.mock.calls.map(([, opts]) => opts.maxBytes)).toEqual([100, 95]);
    const data = Buffer.from('hello').toString('base64');
    expect(jest.mocked(runS2SClawAgent).mock.calls[0]![0].attachments).toEqual([
      { fileName: 'prd.md', mimeType: 'text/markdown', data },
      { fileName: 'notes.md', mimeType: 'text/markdown', data },
    ]);
  });

  it('does not send them again on a later turn of the conversation', async () => {
    await dispatch({ attachments: [file], conversation: { id: 'c1', turn: 1 } });
    expect(buffer).not.toHaveBeenCalled();
  });

  it('refuses them while stored files are encrypted', async () => {
    jest.mocked(workflowTransitRequired).mockReturnValueOnce(true);
    await expect(dispatch({ attachments: [file] })).rejects.toThrow('encryption on');
    expect(runS2SClawAgent).not.toHaveBeenCalled();
  });
});

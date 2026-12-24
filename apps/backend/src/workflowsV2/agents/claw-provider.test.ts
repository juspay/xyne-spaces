import { collectClawResult, withJsonResult } from './claw-provider';

// The SDK root is ESM, which jest does not load; only the schema helper is used at load time.
jest.mock('@xyne/workflow-sdk', () => ({ withOptions: (schema: unknown) => schema }), {
  virtual: true,
});
jest.mock('@xyne/workflow-sdk/agents/host', () => ({ BaseAgentProvider: class {} }), {
  virtual: true,
});
jest.mock('@/config/env', () => ({ config: {} }));
jest.mock('@/database/client', () => ({ db: {} }));
jest.mock('@/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('@/services/clawAgentService', () => ({ runS2SClawAgent: jest.fn() }));
jest.mock('@/automations/services/agent-attachment.service', () => ({
  parseAgentAttachments: jest.fn(() => []),
}));
jest.mock('./agent-runs', () => ({ workflowAgentRuns: {} }));
jest.mock('./identity', () => ({
  listDispatchableClawAgents: jest.fn(),
  resolveClawRunIdentity: jest.fn(),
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

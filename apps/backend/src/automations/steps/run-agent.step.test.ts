import { automationContextStorage } from '../engine/automation-context-storage';
import type { PauseStep } from '../engine/pause-step';
import { runAgentStep } from './run-agent.step';

const mockStore = new Map<string, string>();
const mockRun = jest.fn();

jest.mock('../engine/variable-ref', () => ({ variableRef: (schema: unknown) => schema }));
jest.mock('@/services/redisService', () => ({
  redisService: { set: async (key: string, value: string) => void mockStore.set(key, value) },
}));
jest.mock('../services/claw-client', () => ({
  // With the runs recorded by the time claw is called.
  clawClient: { runAgentForAutomation: (req: unknown) => mockRun(req, [...mockStore.keys()]) },
}));
jest.mock('@/config/env', () => ({ config: { workingHours: { start: 9, end: 18 }, xyneClaw: { callbackUrl: 'http://spaces/' } } }));
jest.mock('@/services/llm/unreadablePrompt', () => ({ unreadableTextValue: async (parts: string[]) => parts.join('') }));
jest.mock('../services/agent-attachment.service', () => ({ parseAgentAttachments: () => [] }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

it('records each dispatch before it is sent, with a new id for a retry', async () => {
  const context = { automation: { workspaceId: 'ws-1' }, steps: {}, trigger: {} } as never;
  const cfg = { agentSlug: 'agent', prompt: 'prompt', outputSchema: {} } as never;
  const inRun = <T>(fn: () => Promise<T>): Promise<T> =>
    automationContextStorage.run({ runId: 'exec-1', stepName: 'step_0' } as never, fn);
  const notJson = { agentRawResult: { status: 'completed', result: 'not json' } };

  for (const step of [() => runAgentStep.execute(cfg, context), () => runAgentStep.onResume(notJson, cfg, context)]) {
    const sent = mockRun.mock.calls.length;
    const pause = (await inRun(step).catch((err: unknown) => err)) as PauseStep;
    expect(pause.name).toBe('PauseStep');
    // Claw is called only when the executor starts the parked step.
    expect(mockRun).toHaveBeenCalledTimes(sent);
    await pause.start?.();
  }

  const ids = mockRun.mock.calls.map(([req]) => {
    const url = new URL((req as { callbackUrl: string }).callbackUrl);
    expect(url.pathname).toBe('/api/internal/automations/claw-callback/exec-1/step_0');
    return url.searchParams.get('runId');
  });
  const keys = ids.map((id) => `automation:agent-run:${id}`);
  expect(new Set(ids).size).toBe(2);
  expect(mockRun.mock.calls.map(([, recorded]) => recorded)).toEqual([[keys[0]], keys]);
});

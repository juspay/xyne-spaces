import { randomBytes } from 'node:crypto';
import { UnreadableString } from '@xyne/spec';
import { assertAgentTextAllowed } from '../engine/agent-text';
import { VariableResolver, resolveAutomationPath } from '../engine/variable-resolver';
import { UnreadableTemplate } from '../engine/unreadable-template';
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
jest.mock('@/database/client', () => ({ db: {} }));
// ESM, which jest does not load; only markdown in a rich text slot uses it.
jest.mock('marked', () => ({ marked: {} }));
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
  // Each run with the workspace it belongs to.
  const keys = ids.map((id) => [`automation:agent-run:${id}:workspace`, `automation:agent-run:${id}`]);
  expect(new Set(ids).size).toBe(2);
  expect(mockRun.mock.calls.map(([, recorded]) => recorded)).toEqual([keys[0], keys.flat()]);
});

describe("an agent's encrypted answer", () => {
  const text = `ENC:v1|dek-1|${randomBytes(48).toString('base64')}`;
  const answer = { summary: text, score: 7, urgent: true, list: [text] };
  const context = { automation: { workspaceId: 'ws-1' }, trigger: {}, steps: { a1: { type: 'RUN_AGENT', output: answer }, w1: { type: 'TRIGGER_WEBHOOK', output: { responseBody: text } } } } as never;
  const resolve = (value: string) => new VariableResolver().resolve(value, context);
  const check = (config: Record<string, unknown>, fields: string[] = []) => () =>
    assertAgentTextAllowed(config, path => resolveAutomationPath(context, path), fields);

  it('is the step\'s output as it came, with the files that were not sent', async () => {
    const raw = { agentRawResult: { status: 'completed', result: answer, filesNotSent: 2 } };
    const cfg = { agentSlug: 'agent', prompt: 'p', outputSchema: { summary: 'string', score: 'number' } } as never;
    await expect(runAgentStep.onResume(raw, cfg, context)).resolves.toEqual({ ...answer, filesNotSent: 2 });
  });

  it('gives its texts as UnreadableStrings, its numbers as they are, and no other step\'s output', () => {
    expect(resolve('{{context.a1.output.summary}}')).toBeInstanceOf(UnreadableString);
    expect(resolve('{{context.a1.output.score}}')).toBe(7);
    expect(resolve('{{context.w1.output.responseBody}}')).toBe(text);
    const joined = resolve('All: {{context.a1.output}}.') as UnreadableTemplate;
    expect(joined).toBeInstanceOf(UnreadableTemplate);
    expect(joined.parts.filter(part => part instanceof UnreadableString)).toHaveLength(2);
    expect(joined.parts.filter(part => typeof part === 'string').join('')).toBe('All: {"summary":"","score":7,"urgent":true,"list":[""]}.');
  });

  it('is taken by a text field, and refused by name anywhere else', () => {
    const ref = '{{context.a1.output.summary}}';
    expect(check({ content: `Hi ${ref}` }, ['content'])).not.toThrow();
    expect(check({ channelId: '{{context.a1.output.score}}' })).not.toThrow();
    expect(check({ channelId: ref }, ['content'])).toThrow('"channelId" can\'t be filled with');
    expect(check({ headers: { 'X-Note': ref } }, ['body'])).toThrow('"headers.X-Note" can\'t be filled with');
    expect(check({ content: '{{context.a1.output}}' }, ['content'])).toThrow('"content" can\'t be filled with');
  });
});

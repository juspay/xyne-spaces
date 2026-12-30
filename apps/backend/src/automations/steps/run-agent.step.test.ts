import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { UnreadableString } from '@xyne/spec';
import { assertAgentTextAllowed } from '../engine/agent-text';
import { VariableResolver, resolveAutomationPath } from '../engine/variable-resolver';
import { JsonPart, UnreadableTemplate } from '../engine/unreadable-template';
import { automationContextStorage } from '../engine/automation-context-storage';
import type { PauseStep } from '../engine/pause-step';
import { ConfigValidator } from '../engine/config-validator';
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
jest.mock('@/config/env', () => ({ config: { enc: { enableDbEncryption: true }, workingHours: { start: 9, end: 18 }, xyneClaw: { callbackUrl: 'http://spaces/' } } }));
jest.mock('@/services/llm/unreadablePrompt', () => ({ unreadableTextValue: async (parts: string[]) => parts.join('') }));
jest.mock('@xyne/shared', () => ({ TAG_FORMAT_REGEX: /./ }));
jest.mock('@/services/decision/ask', () => ({}));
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
    // Kept as an object: its JSON text is made with the texts in place (unreadableJson).
    expect(joined.parts).toEqual(['All: ', expect.any(JsonPart), '.']);
    expect((joined.parts[1] as JsonPart).value).toMatchObject({ score: 7, urgent: true, summary: expect.any(UnreadableString) });
  });

  it('is asked for again when it is empty', async () => {
    const raw = { agentRawResult: { status: 'completed', result: { result: '' } }, agentRetryCount: 3 };
    await expect(runAgentStep.onResume(raw, { agentSlug: 'agent', prompt: 'p' } as never, context)).rejects.toThrow('retries exhausted (3/3): the answer is empty');
  });

  it("is no part of another agent's prompt", () => {
    expect(check({ prompt: 'About {{context.a1.output.summary}}' }, [...runAgentStep.agentTextFields])).toThrow('"prompt" can\'t be filled with');
  });

  it('is taken by a text field, and refused by name anywhere else', () => {
    const ref = '{{context.a1.output.summary}}';
    expect(check({ content: `Hi ${ref}` }, ['content'])).not.toThrow();
    expect(check({ channelId: '{{context.a1.output.score}}' })).not.toThrow();
    expect(check({ channelId: ref }, ['content'])).toThrow('"channelId" can\'t be filled with');
    expect(check({ headers: { 'X-Note': ref } }, ['body'])).toThrow('"headers.X-Note" can\'t be filled with');
    expect(check({ content: '{{context.a1.output}}' }, ['content'])).toThrow('"content" can\'t be only');
  });

  it('is not read back from a step that used it', () => {
    const later = { ...(context as object), steps: { m1: { type: 'SEND_MESSAGE', input: { content: null, channelId: 'c-1' }, output: {}, agentTextIn: ['content'] }, w1: { type: 'TRIGGER_WEBHOOK', output: { status: 200, responseBody: '' }, agentTextIn: ['body'] } } } as never;
    for (const path of ['m1.input.content', 'w1.output.responseBody', 'w1.output.responseJson.id']) {
      expect(() => resolveAutomationPath(later, path)).toThrow(`{{${path}}} isn't kept`);
    }
    expect(resolveAutomationPath(later, 'm1.input.channelId')).toBe('c-1');
    expect(resolveAutomationPath(later, 'w1.output.status')).toBe(200);
  });

  it('is checked when the automation is saved', () => {
    const any = z.object({}).passthrough();
    const other = { configSchema: any, outputSchema: any, unreadableTextFields: ['body', 'content'] };
    const validator = new ConfigValidator({} as never, { has: () => true, get: (type: string) => (type === 'RUN_AGENT' ? runAgentStep : other) } as never);
    const agent = { id: 'a1', type: 'RUN_AGENT', config: { agentSlug: 'agent', prompt: 'p', outputSchema: { summary: 'string', score: 'number' } } };
    const problems = (...steps: object[]) => validator.validate({ steps: [agent, ...steps] } as never).issues.map(issue => issue.path);
    const when = (variable: string, operator: string, value?: unknown) =>
      ({ id: 'c1', type: 'CONDITIONAL', config: { condition: { variable: `{{context.a1.output.${variable}}}`, operator, value }, if_true: [], if_false: [] } });
    const ref = '{{context.a1.output.summary}}';
    const send = { id: 'm1', type: 'SEND_MESSAGE', config: { content: `Hi ${ref}` } };

    expect(problems(send, when('summary', 'contains', 'x'), when('score', 'gt', 5))).toEqual([]);
    expect(problems(when('summary', 'gt', 5))).toEqual(['steps[1].config.condition.operator']);
    expect(problems(when('score', 'eq', ref))).toEqual(['steps[1].config.condition.value']);
    expect(problems({ ...agent, id: 'a2', config: { ...agent.config, prompt: ref } })).toEqual(['steps[1].config.prompt']);
    expect(problems(send, { id: 'm2', type: 'SEND_MESSAGE', config: { content: '{{context.m1.input.content}}' } })).toEqual(['steps[2].config.content']);
    expect(problems(send, { ...when('summary', 'exists'), config: { condition: { variable: '{{context.m1.input.content}}', operator: 'exists' }, if_true: [], if_false: [] } })).toEqual(['steps[2].config.condition.variable']);
    expect(problems({ id: 'm1', type: 'SEND_MESSAGE', config: { content: '{{context.a1.output}}' } })).toEqual(['steps[1].config.content']);
    expect(problems({ id: 'm1', type: 'SEND_MESSAGE', config: { content: 'All: {{context.a1.output}}' } })).toEqual([]);
    expect(problems({ id: 'w1', type: 'TRIGGER_WEBHOOK', config: { method: 'GET', body: ref, encoding: 'FORM' } }, { id: 'm1', type: 'SEND_MESSAGE', config: { content: '{{context.w1.output.responseBody}}' } })).toEqual([]);
    expect(problems({ id: 'w1', type: 'TRIGGER_WEBHOOK', config: { body: ref, encoding: 'FORM' } })).toEqual(['steps[1].config.encoding']);
    expect(problems({ id: 'w1', type: 'TRIGGER_WEBHOOK', config: { body: ref } }, { id: 'm1', type: 'SEND_MESSAGE', config: { content: '{{context.w1.output.responseBody}}' } })).toEqual(['steps[2].config.content']);
  });
});

const sendExternal = jest.fn();
const isEgressGatewayOn = jest.fn(() => false);
const isTwoSided = jest.fn(() => true);
const decode = jest.fn();
const flacOf = jest.fn(async (_audio: Buffer, { oneTrack }: { oneTrack: boolean }) => Buffer.from(oneTrack ? 'flac on one track' : 'flac'));
const decisionStudio = { url: 'https://studio.test/v1/decision', apiKey: 'test-key' };

jest.mock('node:timers/promises', () => ({ setTimeout: async () => {} }));
jest.mock('@/config/env', () => ({ config: { decisionStudio } }));
jest.mock('@/services/encryption/egress', () => ({ sendExternal, isEgressGatewayOn }));
jest.mock('@/services/ingestion/docling/runtime/submitPermits', () => ({
  tryAcquireDoclingSchedulerPermit: async () => ({}),
  releaseDoclingSchedulerPermit: async () => {},
}));
jest.mock('../../audio', () => ({ ...jest.requireActual<object>('../../audio'), decode, flacOf, isTwoSided }));

import { UnreadableString } from '@xyne/spec';
import { PermanentAuditError, type AgentSide, type AuditRule } from '../../types';
import { auditCall } from '.';

const MP3 = Buffer.from('ID3 a recording');
const WAV = Buffer.from('RIFF a recording');
const TWO_MINUTES = new Int16Array(120 * 16_000);
const TWO = [TWO_MINUTES, TWO_MINUTES];
const rule = (id: string): AuditRule => ({
  id,
  name: 'Was rude',
  content: UnreadableString.make('The agent is rude.'),
  part: 'any',
});
const check = (rules = [rule('r1')], { audio = MP3, agentSide = 'right' as AgentSide } = {}) => auditCall.check({ workspaceId: 'w1', audio, agentSide, rules });
const sent = () => {
  const [{ direct, body }] = sendExternal.mock.calls.at(-1)!;
  return { url: direct.url, ...body, audio: Buffer.from(body.audio, 'base64').toString() };
};

const said = (speaker: string, start_s: number, end_s: number, text = 'Good morning') => ({ speaker, start_s, end_s, text });
const telemetry = { silence_gaps: [{ start_s: 40.04, end_s: 119.11 }], agent_long_silences: [], disruptive_interruptions: [] };
const result = (id: string, status: string, evidence_spans: object[] = []) => ({ id, status, probs: { Violation: 0.8 }, evidence_spans });
const answers = (...rule_results: object[]) =>
  sendExternal.mockResolvedValue({ status: 200, body: { transcript: [said('CALLER', 9.97, 12), said('AGENT', 10.02, 14.56)], telemetry, rule_results } });

beforeEach(() => {
  jest.clearAllMocks();
  decode.mockResolvedValue(TWO);
  answers(result('r1', 'compliant'));
});

describe('Decision Studio', () => {
  it('sends the recording as it is, with every rule and the side of the agent', async () => {
    await check([rule('r1'), { ...rule('r2'), part: 'end' }]);
    expect(sendExternal).toHaveBeenCalledTimes(1);
    expect(sent()).toMatchObject({
      url: 'https://studio.test/v1/decision/audit_call',
      audio: 'ID3 a recording',
      agent_channel: 1,
      include_evidence: true,
      rules: [
        { id: 'r1', name: 'Was rude', text: rule('r1').content, checkedOn: 'any' },
        { id: 'r2', checkedOn: 'end' },
      ],
    });
    await check(undefined, { agentSide: 'left' });
    expect(sent().agent_channel).toBe(0);
  });

  it('converts any other recording than an MP3', async () => {
    await check(undefined, { audio: WAV });
    expect(sent()).toMatchObject({ audio: 'flac', agent_channel: 1 });
  });

  it('sends a call with both people on one track as one track, and lets the service tell them apart', async () => {
    isTwoSided.mockReturnValueOnce(false).mockReturnValueOnce(false);
    await check();
    expect(sent()).toMatchObject({ audio: 'flac on one track', agent_channel: 'auto' });
    decode.mockResolvedValue([TWO_MINUTES]);
    await check();
    expect(sent()).toMatchObject({ audio: 'ID3 a recording', agent_channel: 'auto' });
  });

  it('places a break at the turn of the speaker it cites, or at the silence', async () => {
    answers(
      result('r1', 'violation', [
        { ts: '0:40.0-1:59.1', speaker: 'SILENCE', quote: '[79.1s both channels silent]' },
        { ts: '0:10.0', speaker: 'AGENT', quote: 'Whatever ' },
      ]),
    );
    await expect(check()).resolves.toEqual([
      {
        ruleId: 'r1',
        result: 'broken',
        probability: 0.8,
        moments: [
          { startSeconds: 40.04, endSeconds: 119.11, speaker: null, quote: 'Nobody speaks for 79 seconds' },
          { startSeconds: 10.02, endSeconds: 14.56, speaker: 'agent', quote: 'Whatever' },
        ],
      },
    ]);
  });

  it('keeps a break without a place when its time is not one in the call', async () => {
    answers(result('r1', 'violation', [{ ts: '9:00.0', speaker: 'AGENT', quote: 'Whatever' }, { ts: 'the end', speaker: 'AGENT' }]));
    await expect(check()).resolves.toMatchObject([{ result: 'broken', moments: [] }]);
  });

  it('leaves a rule unchecked when the service is not sure of it, or gives nothing for it', async () => {
    answers(result('r1', 'review', [{ ts: '0:10.0', speaker: 'AGENT', quote: 'Whatever' }]), result('r2', 'not_applicable'));
    await expect(check([rule('r1'), rule('r2'), rule('r3')])).resolves.toEqual([
      { ruleId: 'r1', result: 'unchecked', probability: null, moments: [] },
      { ruleId: 'r2', result: 'not_broken', probability: null, moments: [] },
      { ruleId: 'r3', result: 'unchecked', probability: null, moments: [] },
    ]);
  });

  it('fails when none of the rules was checked, or the answer has another form', async () => {
    answers();
    await expect(check()).rejects.toThrow('checked none of the rules');
    sendExternal.mockResolvedValue({ status: 200, body: { rule_results: 'none' } });
    await expect(check()).rejects.toThrow("can't be read");
  });

  it('asks again when Decision Studio is down, and not when it refuses the key', async () => {
    sendExternal.mockResolvedValueOnce({ status: 503, body: null });
    await expect(check()).resolves.toMatchObject([{ result: 'not_broken' }]);
    sendExternal.mockReset().mockResolvedValue({ status: 401, body: null });
    await expect(check()).rejects.toThrow(PermanentAuditError);
    expect(sendExternal).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['has no line', []],
    ['has lines of a few letters only', [said('AGENT', 1, 2, 'Hmm.'), said('AGENT', 3, 4, 'Hmm.')]],
    ['has more in a line than anyone can say', [said('AGENT', 1, 3, 'ha '.repeat(60))]],
  ])('refuses a call in which the agent %s, whatever it finds in it', async (_, lines) => {
    const body = { transcript: [said('CALLER', 9.97, 12), ...lines], telemetry, rule_results: [result('r1', 'violation')] };
    sendExternal.mockResolvedValue({ status: 200, body });
    const refused = check();
    await expect(refused).rejects.toThrow('Little or no agent speech');
    await expect(refused).rejects.toBeInstanceOf(PermanentAuditError);
  });

  it('says why it cannot be used', () => {
    expect(auditCall.unavailable()).toBeNull();
    isEgressGatewayOn.mockReturnValueOnce(true);
    expect(auditCall.unavailable()).toContain('encryption');
  });
});

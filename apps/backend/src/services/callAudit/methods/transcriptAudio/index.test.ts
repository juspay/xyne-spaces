const sendExternal = jest.fn();
const requestClassifierAnswers = jest.fn();
const isEgressGatewayOn = jest.fn(() => false);
const isEngineConfigured = jest.fn(() => true);
const callIn = jest.fn();
const decisionStudio = { url: 'https://studio.test/v1/decision', apiKey: 'test-key' };
class JoinedText {
  constructor(readonly parts: string) {}
}

jest.mock('node:timers/promises', () => ({ setTimeout: async () => {} }));
jest.mock('@/config/env', () => ({ config: { decisionStudio } }));
jest.mock('@/utils/logger', () => ({ logger: { warn: jest.fn(), info: jest.fn() } }));
jest.mock('@/services/decision/classifierClient', () => ({ requestClassifierAnswers }));
jest.mock('@/services/decision/targets', () => ({ classifierTarget: (engine: string) => engine, isEngineConfigured }));
jest.mock('@/services/encryption/egress', () => ({
  sendExternal,
  isEgressGatewayOn,
  JoinedText,
  unreadableText: (parts: TemplateStringsArray, name: string) => `${parts[0]}${name}${parts[1]}<sealed>`,
}));
jest.mock('@/services/ingestion/docling/runtime/submitPermits', () => ({
  tryAcquireDoclingSchedulerPermit: async () => ({}),
  releaseDoclingSchedulerPermit: async () => {},
}));
// A clip is written as the seconds it covers.
jest.mock('../../audio', () => ({ decode: async () => [], wavOf: (track: string, from: number, to: number) => `${track} ${from.toFixed(1)}-${to.toFixed(1)}` }));
jest.mock('../../turns', () => ({ ...jest.requireActual<object>('../../turns'), callIn }));

import { UnreadableString } from '@xyne/spec';
import { PermanentAuditError, type AuditRule } from '../../types';
import { transcriptAudio } from '.';

const turns = [
  { start: 1, end: 3, speaker: 'agent' },
  { start: 4, end: 6, speaker: 'customer' },
  { start: 30, end: 33, speaker: 'agent' },
];
const call = { seconds: 40, turns, tracks: { agent: 'agent', customer: 'customer', both: 'both' } };
const SAID: Record<string, string> = { 'agent 0.8-3.2': 'Hello', 'customer 3.8-6.2': 'My ride did not come', 'agent 29.8-33.2': 'Whatever' };
const rule = (over: Partial<AuditRule> = {}): AuditRule => ({
  id: 'r1',
  name: 'Was rude',
  content: UnreadableString.make('The agent is rude.'),
  part: 'any',
  checkedIn: 'both',
  voice: 'agent',
  ...over,
});
const check = (...rules: AuditRule[]) => transcriptAudio.check({ workspaceId: 'w1', audio: Buffer.from(''), agentSide: 'left', rules });

type Body = { fusion_mode: string; messages: { audio: string }[]; questions: { id: string; text: string; options: string[] }[] };
const bodies = (mode: string): Body[] => sendExternal.mock.calls.map(([{ body }]) => body as Body).filter(({ fusion_mode }) => fusion_mode === mode);

/** Decision Studio: hears the break in the given clips. */
function hears(chanceIn: Record<string, number>, said = SAID) {
  sendExternal.mockImplementation(async ({ body }: { body: Body }) => {
    const clip = body.messages[0]!.audio;
    if (body.fusion_mode === 'auto') return { status: 200, body: { answers: [], stt: { text: said[clip] ?? '' } } };
    const answers = body.questions.map(({ id, options }) => ({ id, probs: Object.fromEntries(options.map((option, i) => [option, i === 0 ? (chanceIn[clip] ?? 0.1) : 0.1])) }));
    return { status: 200, body: { answers } };
  });
}

/** XOR: how likely each rule is broken, and the place it picks. */
function reads(score: number, choice = 'none') {
  requestClassifierAnswers.mockImplementation(async (_state: unknown, questions: Record<string, { type: string }>) =>
    Object.fromEntries(
      Object.entries(questions).map(([key, { type }]) => [key, type === 'noul' ? { type, noul: score } : { type, choice, probabilities: { [choice]: 0.9 } }]),
    ),
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  callIn.mockResolvedValue(call);
  hears({});
  reads(0.1);
});

describe('Transcript + Decision Studio', () => {
  it('gives XOR the transcript with speakers, times and silences, and each rule as name and text', async () => {
    await check(rule({ checkedIn: 'transcript' }));
    expect(requestClassifierAnswers.mock.calls[0]![0]).toMatchObject({
      transcript: [
        '1 [0:01.0-0:03.0] agent: Hello',
        '2 [0:04.0-0:06.0] customer: My ride did not come',
        '(silence, 24.0 seconds)',
        '3 [0:30.0-0:33.0] agent: Whatever',
        '(silence, 7.0 seconds)',
        '(the recording ends at 0:40.0)',
      ].join('\n'),
      rules: { R1: new JoinedText('Was rude. <sealed>' as never) },
    });
    expect(bodies('dcn_only')).toEqual([]);
  });

  it('places a break in the words at the line picked, with what was said', async () => {
    reads(0.8, 'L3');
    await expect(check(rule({ checkedIn: 'transcript' }))).resolves.toEqual([
      { ruleId: 'r1', result: 'broken', probability: 0.8, moments: [{ startSeconds: 30, endSeconds: 33, speaker: 'agent', quote: 'Whatever' }] },
    ]);
  });

  it('can place a break at a long silence', async () => {
    reads(0.8, 'S1');
    const [found] = await check(rule({ checkedIn: 'transcript' }));
    expect(found!.moments).toEqual([{ startSeconds: 6, endSeconds: 30, speaker: null, quote: 'Nobody speaks for 24 seconds' }]);
  });

  it("offers only the agent's lines, and for the end of the call only the last", async () => {
    reads(0.8, 'L3');
    await check(rule({ checkedIn: 'transcript' }), rule({ id: 'r2', part: 'end', checkedIn: 'transcript' }));
    const { R1_0, R2_0 } = requestClassifierAnswers.mock.calls[1]![1];
    expect(Object.keys(R1_0.criteria)).toEqual(['L1', 'S1', 'L3', 'none']);
    expect(Object.keys(R2_0.criteria)).toEqual(['L3', 'none']);
  });

  it('takes a break back when no line shows it', async () => {
    reads(0.8, 'none');
    await expect(check(rule({ checkedIn: 'transcript' }))).resolves.toEqual([{ ruleId: 'r1', result: 'not_broken', probability: null, moments: [] }]);
  });

  it('hears the likeliest turns on their own, and places a break there', async () => {
    hears({ 'agent 29.8-33.2': 0.9 });
    await expect(check(rule({ checkedIn: 'audio' }))).resolves.toEqual([
      { ruleId: 'r1', result: 'broken', probability: 0.9, moments: [{ startSeconds: 30, endSeconds: 33, speaker: 'agent', quote: null }] },
    ]);
    expect(bodies('dcn_only').map(({ messages }) => messages[0]!.audio).sort()).toEqual(['agent 0.8-3.2', 'agent 0.8-33.2', 'agent 29.8-33.2']);
    expect(requestClassifierAnswers).not.toHaveBeenCalled();
  });

  it('for a rule on both voices hears what is around a turn, told who speaks when', async () => {
    await check(rule({ checkedIn: 'audio', voice: 'both' }));
    const alone = bodies('dcn_only').find(({ messages }) => messages[0]!.audio === 'both 0.0-6.0')!;
    expect(alone.questions[0]!.text).toContain('0:01.0 to 0:03.0 Agent: Hello\n0:04.0 to 0:06.0 Customer: My ride did not come');
  });

  it('makes one moment, with the quote, of a break that is both heard and read', async () => {
    hears({ 'agent 29.8-33.2': 0.9 });
    reads(0.7, 'L3');
    await expect(check(rule())).resolves.toEqual([
      { ruleId: 'r1', result: 'broken', probability: 0.9, moments: [{ startSeconds: 30, endSeconds: 33, speaker: 'agent', quote: 'Whatever' }] },
    ]);
  });

  it('leaves a rule unchecked when one of its checks fails and the other finds nothing', async () => {
    requestClassifierAnswers.mockResolvedValue(null);
    const found = await check(rule(), rule({ id: 'r2', checkedIn: 'audio' }));
    expect(found.map(({ result }) => result)).toEqual(['unchecked', 'not_broken']);
  });

  it('asks again when Decision Studio is down, and not when it refuses the key', async () => {
    hears({});
    sendExternal.mockResolvedValueOnce({ status: 503, body: null });
    await expect(check(rule({ checkedIn: 'audio' }))).resolves.toMatchObject([{ result: 'not_broken' }]);
    sendExternal.mockReset().mockResolvedValue({ status: 401, body: null });
    await expect(check(rule({ checkedIn: 'audio' }))).rejects.toThrow(PermanentAuditError);
    expect(sendExternal).toHaveBeenCalledTimes(1);
  });

  it('gives up on the whole transcript once a turn cannot be transcribed', async () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ start: i * 5, end: i * 5 + 3, speaker: 'agent' }));
    callIn.mockResolvedValue({ ...call, seconds: 200, turns: many });
    sendExternal.mockResolvedValue({ status: 503, body: null });
    await expect(check(rule({ checkedIn: 'transcript' }))).rejects.toThrow('None of the rules could be checked');
    await new Promise(setImmediate);
    // Three tries for the first turns, not for all 40.
    expect(sendExternal.mock.calls.length).toBeLessThan(12);
  });

  it('refuses a call in which the agent never speaks', async () => {
    callIn.mockResolvedValue({ ...call, turns: [turns[1]] });
    await expect(check(rule())).rejects.toThrow('No agent speech was found');
  });

  it('says why it cannot be used', () => {
    expect(transcriptAudio.unavailable()).toBeNull();
    isEgressGatewayOn.mockReturnValueOnce(true);
    expect(transcriptAudio.unavailable()).toContain('encryption');
    isEngineConfigured.mockReturnValueOnce(false);
    expect(transcriptAudio.unavailable()).toContain('XOR_URL');
  });
});
